package dev.pmndre.pine

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.getcapacitor.JSObject
import java.io.File
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min

/**
 * On-device text-to-speech for Android Read Aloud (`PineNeuralTts` + `TextToSpeech` + `AudioTrack`).
 *
 * - When an on-device Supertonic neural voice pack is selected and supports the reply language,
 *   synthesises mono 16-bit PCM directly in memory (zero temporary WAV files) with 1-ahead
 *   pre-synthesis on a dedicated executor so sentence N+1 synthesises while sentence N plays.
 * - Falls back seamlessly to Android's offline `TextToSpeech` (`!voice.isNetworkConnectionRequired`)
 *   when `"system"` is selected, a language isn't covered, or neural synthesis fails.
 * - Measures the exact 24-band spectrum (`PineSoundMeter.measurePcm16`, matching `src/tui/levels.ts`)
 *   and streams PCM through `AudioTrack` while emitting `{ type: "bars", id, bars }` locked to
 *   `AudioTrack.playbackHeadPosition`.
 * - Coordinates with `PinePlaybackService` for background / lock-screen playback controls and
 *   requests transient ducking audio focus (`AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`) only while
 *   speaking.
 */
internal class PineSpeech(
	private val context: Context,
	private val neuralTts: PineNeuralTts? = null,
	private val emit: (JSObject) -> Unit,
) {
	private data class Pending(
		val id: String,
		val text: String,
		val language: String?,
		val forceSystem: Boolean = false,
	)

	private data class Prefetch(
		val itemId: String,
		val packId: String,
		val gen: Int,
		val future: Future<PineNeuralTts.Result?>,
	)

	private val main = Handler(Looper.getMainLooper())
	private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
	private val seq = AtomicInteger(0)
	private val playbackGen = AtomicInteger(0)
	private val neuralActivityGen = AtomicInteger(0)
	private val playerExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-speech-play").apply { isDaemon = true }
	}
	private val synthExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-speech-synth").apply { isDaemon = true }
	}

	private var tts: TextToSpeech? = null
	private var ready = false
	private var initFailed = false
	private val queue = ArrayDeque<Pending>()
	private var currentItem: Pending? = null
	private var currentFile: File? = null
	private var prefetch: Prefetch? = null
	private var speakingDirect = false
	private var activeVoiceKey: String? = null
	private var lastPulseAt = 0L
	private var focusRequest: AudioFocusRequest? = null
	private var hasFocus = false
	@Volatile
	private var destroyed = false
	private var sessionActive = false
	private var sessionTitle: String? = null
	private var sessionSubtitle: String? = null
	private var serviceActive = false

	private val isSpeaking: Boolean
		get() = currentItem != null || queue.isNotEmpty()

	private val remoteStopCallback: () -> Unit = {
		main.post { handleRemoteStopOnMain() }
	}

	private val idleUnloadRunnable = Runnable {
		val neural = neuralTts ?: return@Runnable
		if (destroyed || sessionActive || isSpeaking) return@Runnable
		val snap = neuralActivityGen.get()
		runCatching {
			synthExecutor.execute {
				if (!destroyed && neuralActivityGen.get() == snap) {
					runCatching { neural.unload() }
				}
			}
		}
	}

	private val trackLock = Any()
	private var activeTrack: AudioTrack? = null

	fun speak(text: String, id: String?, language: String?, flush: Boolean) {
		val clean = text.trim()
		if (clean.isEmpty()) return
		neuralActivityGen.incrementAndGet()
		main.post {
			if (destroyed) return@post
			val uttId = id?.trim()?.takeIf { it.isNotEmpty() } ?: "utt-${seq.incrementAndGet()}"
			if (flush) stopOnMain(notifyActive = true)
			cancelIdleUnloadOnMain()
			val item = Pending(uttId, clean, language?.trim()?.takeIf { it.isNotEmpty() })
			queue.addLast(item)
			if (sessionActive && !serviceActive) startOrUpdatePlaybackService()
			if (currentItem == null) {
				pumpOnMain()
			} else {
				maybePrefetchNextOnMain()
			}
		}
	}

	/** Best-effort background warmup of the active neural voice pack when a Read Aloud session starts. */
	fun warmUpNeural() {
		val neural = neuralTts ?: return
		if (destroyed) return
		neuralActivityGen.incrementAndGet()
		main.post { cancelIdleUnloadOnMain() }
		runCatching {
			synthExecutor.execute {
				if (!destroyed) runCatching { neural.warmUp() }
			}
		}
	}

	fun setSession(active: Boolean, title: String?, subtitle: String?) {
		if (active) neuralActivityGen.incrementAndGet()
		main.post {
			if (destroyed) return@post
			sessionActive = active
			if (active) {
				cancelIdleUnloadOnMain()
				sessionTitle = title?.trim()?.takeIf { it.isNotEmpty() }
				sessionSubtitle = subtitle?.trim()?.takeIf { it.isNotEmpty() }
				startOrUpdatePlaybackService()
			} else if (!isSpeaking) {
				stopPlaybackService()
				scheduleIdleUnloadOnMain()
			}
		}
	}

	fun stop() {
		// Increment synchronously before posting to main so callers such as voiceModelDelete abort
		// any in-flight neural synthesis immediately.
		playbackGen.incrementAndGet()
		main.post { stopOnMain(notifyActive = true) }
	}

	fun stopFromLifecycle() {
		main.post {
			// Keep Read Aloud playback alive across screen-off / background transitions while a session is active.
			if (sessionActive) return@post
			stopOnMain(notifyActive = true)
		}
	}

	fun shutdown() {
		val teardown: () -> Unit = {
			destroyed = true
			sessionActive = false
			cancelIdleUnloadOnMain()
			stopOnMain(notifyActive = false)
			val engine = tts
			tts = null
			ready = false
			activeVoiceKey = null
			runCatching { engine?.shutdown() }
			val neural = neuralTts
			if (neural != null) {
				Thread({ runCatching { neural.unload() } }, "pine-tts-unload").apply { isDaemon = true }.start()
			}
			runCatching { synthExecutor.shutdownNow() }
			runCatching { playerExecutor.shutdownNow() }
		}
		if (Looper.myLooper() == Looper.getMainLooper()) teardown() else main.post(teardown)
	}

	private fun ensureEngineOnMain() {
		if (tts != null || destroyed) return
		val engine = TextToSpeech(context.applicationContext) { status ->
			main.post {
				if (destroyed) return@post
				if (status != TextToSpeech.SUCCESS) {
					initFailed = true
					if (currentItem == null) pumpOnMain()
					return@post
				}
				val instance = tts ?: return@post
				instance.setAudioAttributes(speechAudioAttributes())
				instance.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
					override fun onStart(utteranceId: String?) {
						main.post {
							val cur = currentItem ?: return@post
							if (utteranceId == null || utteranceId != cur.id || !speakingDirect) return@post
							lastPulseAt = 0L
							emit(JSObject().put("type", "start").put("id", utteranceId))
						}
					}

					override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
						main.post {
							val cur = currentItem ?: return@post
							if (utteranceId == null || utteranceId != cur.id || !speakingDirect) return@post
							val now = System.currentTimeMillis()
							if (now - lastPulseAt < 70L) return@post
							lastPulseAt = now
							emit(JSObject().put("type", "pulse").put("id", utteranceId))
						}
					}

					override fun onDone(utteranceId: String?) {
						main.post {
							val cur = currentItem ?: return@post
							if (utteranceId == null || utteranceId != cur.id) return@post
							if (speakingDirect) {
								finishOnMain(utteranceId, null)
								return@post
							}
							val wavFile = currentFile
							currentFile = null
							if (wavFile == null || !wavFile.exists()) {
								speakDirectOnMain(cur)
								return@post
							}
							val gen = playbackGen.get()
							runCatching {
								playerExecutor.execute { playSynthesisedWav(cur, wavFile, gen) }
							}
						}
					}

					override fun onStop(utteranceId: String?, interrupted: Boolean) {
						main.post { finishOnMain(utteranceId, null) }
					}

					@Deprecated("Deprecated in Java")
					override fun onError(utteranceId: String?) {
						main.post { handleSynthesisErrorOnMain(utteranceId, "On-device speech synthesis failed.") }
					}

					override fun onError(utteranceId: String?, errorCode: Int) {
						main.post { handleSynthesisErrorOnMain(utteranceId, "On-device speech synthesis failed ($errorCode).") }
					}
				})
				ready = true
				if (currentItem == null) pumpOnMain()
			}
		}
		tts = engine
	}

	private fun handleSynthesisErrorOnMain(utteranceId: String?, message: String) {
		val cur = currentItem
		if (utteranceId == null || cur == null || utteranceId != cur.id) return
		cleanupCurrentFile()
		if (!speakingDirect) {
			speakDirectOnMain(cur)
		} else {
			finishOnMain(utteranceId, message)
		}
	}

	private fun pumpOnMain() {
		if (destroyed || currentItem != null) return
		while (queue.isNotEmpty()) {
			val item = queue.first()
			val pack = if (item.forceSystem) null else neuralTts?.resolvePack(item.language)
			if (pack != null) {
				queue.removeFirst()
				requestAudioFocus()
				currentItem = item
				speakingDirect = false
				val gen = playbackGen.get()
				val existing = prefetch
				val future = if (existing != null && existing.itemId == item.id && existing.packId == pack.id && existing.gen == gen) {
					prefetch = null
					existing.future
				} else {
					if (existing?.itemId == item.id) clearPrefetchOnMain()
					submitNeuralSynth(item, pack, gen)
				}
				if (future == null) {
					fallbackToSystemOnMain(item, gen)
					return
				}
				val submitted = runCatching {
					playerExecutor.execute { playNeural(item, future, gen) }
				}.isSuccess
				if (!submitted) {
					future.cancel(false)
					currentItem = null
					emitDone(item.id, null)
					continue
				}
				maybePrefetchNextOnMain()
				return
			}

			if (!ready) {
				if (initFailed) {
					queue.removeFirst()
					emitDone(item.id, "On-device text-to-speech is not available on this device.")
					continue
				}
				ensureEngineOnMain()
				return
			}
			val engine = tts ?: return
			queue.removeFirst()
			if (prefetch?.itemId == item.id) clearPrefetchOnMain()
			if (startSystemSynthesisOnMain(engine, item)) {
				maybePrefetchNextOnMain()
				return
			}
		}
		clearPrefetchOnMain()
		abandonAudioFocus()
		if (!sessionActive) stopPlaybackService()
		scheduleIdleUnloadOnMain()
	}

	private fun maybePrefetchNextOnMain() {
		if (destroyed) return
		val next = queue.firstOrNull() ?: return
		if (next.forceSystem) return
		val pack = neuralTts?.resolvePack(next.language) ?: return
		val gen = playbackGen.get()
		val existing = prefetch
		if (existing != null && existing.itemId == next.id && existing.packId == pack.id && existing.gen == gen) {
			return
		}
		clearPrefetchOnMain()
		val future = submitNeuralSynth(next, pack, gen) ?: return
		prefetch = Prefetch(next.id, pack.id, gen, future)
	}

	private fun clearPrefetchOnMain() {
		val prev = prefetch
		prefetch = null
		prev?.future?.cancel(false)
	}

	private fun submitNeuralSynth(
		item: Pending,
		pack: PineVoiceModels.PackSpec,
		gen: Int,
	): Future<PineNeuralTts.Result?>? {
		val neural = neuralTts ?: return null
		return runCatching {
			synthExecutor.submit(Callable {
				if (playbackGen.get() != gen || destroyed) return@Callable null
				neural.synthesize(pack, item.text, item.language) {
					playbackGen.get() == gen && !destroyed
				}
			})
		}.getOrNull()
	}

	private fun startSystemSynthesisOnMain(engine: TextToSpeech, item: Pending): Boolean {
		applyLocaleAndOfflineVoice(engine, item.language)
		requestAudioFocus()
		currentItem = item
		speakingDirect = false
		val wavFile = File(context.cacheDir, "pine-tts-${seq.incrementAndGet()}.wav")
		currentFile = wavFile
		val params = Bundle().apply {
			putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, item.id)
			putString(TextToSpeech.Engine.KEY_FEATURE_NETWORK_SYNTHESIS, "false")
		}
		val rc = runCatching { engine.synthesizeToFile(item.text, params, wavFile, item.id) }
			.getOrDefault(TextToSpeech.ERROR)
		if (rc == TextToSpeech.SUCCESS) return true
		cleanupCurrentFile()
		return speakDirectOnMain(item)
	}

	private fun fallbackToSystemOnMain(item: Pending, gen: Int) {
		if (destroyed || playbackGen.get() != gen || currentItem?.id != item.id) return
		if (initFailed) {
			finishOnMain(item.id, "On-device text-to-speech is not available on this device.")
			return
		}
		val engine = tts
		if (!ready || engine == null) {
			// Put item back at the front marked `forceSystem` so TextToSpeech init does not retry
			// the failing neural path a second time.
			currentItem = null
			queue.addFirst(item.copy(forceSystem = true))
			ensureEngineOnMain()
			return
		}
		if (!startSystemSynthesisOnMain(engine, item)) {
			if (currentItem == null) pumpOnMain()
		}
	}

	private fun playNeural(item: Pending, future: Future<PineNeuralTts.Result?>, gen: Int) {
		if (playbackGen.get() != gen || destroyed) return
		val result = try {
			future.get()
		} catch (_: CancellationException) {
			return
		} catch (_: InterruptedException) {
			return
		} catch (_: Exception) {
			null
		}
		if (playbackGen.get() != gen || destroyed) return
		if (result == null) {
			main.post { fallbackToSystemOnMain(item, gen) }
			return
		}
		if (result.aborted) return
		if (result.pcm16.isEmpty() || result.sampleRate <= 0) {
			main.post { fallbackToSystemOnMain(item, gen) }
			return
		}
		val played = playPcm16(item, result.pcm16, 0, result.pcm16.size, result.sampleRate, channels = 1, gen = gen)
		if (playbackGen.get() == gen && !destroyed) {
			if (!played) {
				main.post { fallbackToSystemOnMain(item, gen) }
			} else {
				main.post { finishOnMain(item.id, null) }
			}
		}
	}

	private fun speakDirectOnMain(item: Pending): Boolean {
		val engine = tts
		if (engine == null || destroyed || currentItem?.id != item.id) return false
		speakingDirect = true
		val params = Bundle().apply {
			putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, item.id)
			putString(TextToSpeech.Engine.KEY_FEATURE_NETWORK_SYNTHESIS, "false")
		}
		val rc = runCatching { engine.speak(item.text, TextToSpeech.QUEUE_FLUSH, params, item.id) }
			.getOrDefault(TextToSpeech.ERROR)
		if (rc == TextToSpeech.SUCCESS) return true
		currentItem = null
		speakingDirect = false
		emitDone(item.id, "Could not start on-device text-to-speech.")
		return false
	}

	private fun playSynthesisedWav(item: Pending, wavFile: File, gen: Int) {
		fun fallbackDirect() {
			main.post {
				if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
			}
		}

		val bytes = try {
			wavFile.readBytes()
		} catch (_: Exception) {
			null
		} finally {
			runCatching { wavFile.delete() }
		}
		if (playbackGen.get() != gen || destroyed) return
		val wav = bytes?.let { PineSoundMeter.parseWav(it) }
		if (bytes == null || wav == null || wav.dataLength <= 0) {
			fallbackDirect()
			return
		}

		val played = playPcm16(item, bytes, wav.dataOffset, wav.dataLength, wav.sampleRate, wav.channels, gen)
		if (playbackGen.get() == gen && !destroyed) {
			if (!played) fallbackDirect()
			else main.post { finishOnMain(item.id, null) }
		}
	}

	/**
	 * Stream mono/stereo 16-bit PCM through `AudioTrack`, emitting real 24-band spectrum `bars`
	 * locked to `AudioTrack.playbackHeadPosition`. Returns `false` if playback could not start.
	 */
	private fun playPcm16(
		item: Pending,
		bytes: ByteArray,
		dataOffset: Int,
		dataLength: Int,
		sampleRate: Int,
		channels: Int,
		gen: Int,
	): Boolean {
		val rows = PineSoundMeter.measurePcm16(bytes, dataOffset, dataLength, sampleRate, channels)
		val channelOut = if (channels == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
		val frameBytes = channels * 2
		val totalFrames = dataLength / frameBytes
		val minBuf = AudioTrack.getMinBufferSize(sampleRate, channelOut, AudioFormat.ENCODING_PCM_16BIT)
		if (minBuf <= 0) return false
		val bufBytes = max(minBuf, sampleRate * frameBytes / 5) // ~200 ms playback buffer
		val track = try {
			AudioTrack.Builder()
				.setAudioAttributes(speechAudioAttributes())
				.setAudioFormat(
					AudioFormat.Builder()
						.setSampleRate(sampleRate)
						.setEncoding(AudioFormat.ENCODING_PCM_16BIT)
						.setChannelMask(channelOut)
						.build(),
				)
				.setBufferSizeInBytes(bufBytes)
				.setTransferMode(AudioTrack.MODE_STREAM)
				.build()
		} catch (_: Exception) {
			return false
		}
		if (track.state != AudioTrack.STATE_INITIALIZED) {
			runCatching { track.release() }
			return false
		}

		val canStart = synchronized(trackLock) {
			if (playbackGen.get() != gen || destroyed) {
				runCatching { track.release() }
				false
			} else {
				activeTrack = track
				true
			}
		}
		if (!canStart) return true

		var lastRow = -1
		var startedPlayback = false
		fun emitRowForHead() {
			if (rows.isEmpty() || playbackGen.get() != gen) return
			val head = track.playbackHeadPosition.toLong() and 0xffffffffL
			val row = ((head * 10L) / sampleRate).toInt().coerceIn(0, rows.size - 1)
			if (row != lastRow) {
				lastRow = row
				val bars = rows[row]
				main.post {
					if (playbackGen.get() != gen || currentItem?.id != item.id) return@post
					emit(JSObject().put("type", "bars").put("id", item.id).put("bars", PineSoundMeter.toJSArray(bars)))
				}
			}
		}

		var playFailed = false
		try {
			track.play()
			startedPlayback = true
			main.post {
				if (playbackGen.get() != gen || currentItem?.id != item.id) return@post
				emit(JSObject().put("type", "start").put("id", item.id))
			}
			val chunkBytes = max(frameBytes, (sampleRate / 20) * frameBytes) // ~50 ms slices
			var offset = dataOffset
			val end = dataOffset + dataLength
			while (offset < end && playbackGen.get() == gen) {
				val n = min(chunkBytes, end - offset)
				val written = track.write(bytes, offset, n, AudioTrack.WRITE_BLOCKING)
				if (written <= 0) break
				offset += written
				emitRowForHead()
			}
			// Drain buffered tail while keeping bars locked to the exact speaker playback head.
			val drainDeadline = System.currentTimeMillis() + max(500L, (bufBytes.toLong() * 1000L) / (sampleRate * frameBytes) + 400L)
			while (playbackGen.get() == gen && System.currentTimeMillis() < drainDeadline) {
				val head = track.playbackHeadPosition.toLong() and 0xffffffffL
				emitRowForHead()
				if (head >= totalFrames) break
				try {
					Thread.sleep(40L)
				} catch (_: InterruptedException) {
					break
				}
			}
		} catch (_: Exception) {
			playFailed = true
		} finally {
			synchronized(trackLock) {
				if (activeTrack === track) activeTrack = null
				runCatching { track.stop() }
				runCatching { track.release() }
			}
		}

		return !(playFailed && !startedPlayback)
	}

	private fun applyLocaleAndOfflineVoice(engine: TextToSpeech, language: String?) {
		val target = language?.let { Locale.forLanguageTag(it) } ?: Locale.getDefault()
		val key = target.toLanguageTag()
		if (key == activeVoiceKey) return
		val localVoices = runCatching { engine.voices }
			.getOrNull()
			?.filter { !it.isNetworkConnectionRequired && it.locale != null }
			.orEmpty()
		val best = localVoices.firstOrNull {
			it.locale.language.equals(target.language, ignoreCase = true) &&
				(target.country.isEmpty() || it.locale.country.equals(target.country, ignoreCase = true))
		} ?: localVoices.firstOrNull {
			it.locale.language.equals(target.language, ignoreCase = true)
		}
		if (best != null) {
			runCatching { engine.voice = best }
		} else {
			runCatching { engine.language = target }
		}
		activeVoiceKey = key
	}

	private fun finishOnMain(utteranceId: String?, error: String?) {
		val cur = currentItem ?: return
		if (utteranceId == null || utteranceId != cur.id) return
		currentItem = null
		speakingDirect = false
		cleanupCurrentFile()
		emitDone(utteranceId, error)
		if (queue.isNotEmpty()) {
			pumpOnMain()
		} else {
			clearPrefetchOnMain()
			abandonAudioFocus()
			if (!sessionActive) stopPlaybackService()
			scheduleIdleUnloadOnMain()
		}
	}

	private fun stopOnMain(notifyActive: Boolean) {
		playbackGen.incrementAndGet()
		clearPrefetchOnMain()
		synchronized(trackLock) {
			val track = activeTrack
			activeTrack = null
			if (track != null) {
				runCatching { track.pause() }
				runCatching { track.flush() }
				runCatching { track.stop() }
			}
		}
		val pending = ArrayList<String>(queue.size + 1)
		currentItem?.let { pending.add(it.id) }
		currentItem = null
		speakingDirect = false
		cleanupCurrentFile()
		while (queue.isNotEmpty()) pending.add(queue.removeFirst().id)
		runCatching { tts?.stop() }
		abandonAudioFocus()
		if (!sessionActive) stopPlaybackService()
		scheduleIdleUnloadOnMain()
		if (notifyActive) {
			for (id in pending) emitDone(id, null)
		}
	}

	private fun cancelIdleUnloadOnMain() {
		main.removeCallbacks(idleUnloadRunnable)
	}

	private fun scheduleIdleUnloadOnMain() {
		main.removeCallbacks(idleUnloadRunnable)
		if (neuralTts != null && !destroyed && !sessionActive && !isSpeaking) {
			main.postDelayed(idleUnloadRunnable, IDLE_UNLOAD_MS)
		}
	}

	private fun startOrUpdatePlaybackService() {
		PinePlaybackService.onRemoteStop = remoteStopCallback
		serviceActive = PinePlaybackService.startOrUpdate(
			context = context,
			title = sessionTitle,
			subtitle = sessionSubtitle,
		)
	}

	private fun stopPlaybackService() {
		if (PinePlaybackService.onRemoteStop === remoteStopCallback) {
			PinePlaybackService.onRemoteStop = null
		}
		if (serviceActive) {
			serviceActive = false
			PinePlaybackService.stop(context)
		}
	}

	private fun handleRemoteStopOnMain() {
		if (destroyed) {
			stopPlaybackService()
			return
		}
		val wasActive = sessionActive || isSpeaking || serviceActive
		sessionActive = false
		stopOnMain(notifyActive = true)
		if (wasActive) emit(JSObject().put("type", "remoteStop"))
	}

	private fun cleanupCurrentFile() {
		currentFile?.let { runCatching { it.delete() } }
		currentFile = null
	}

	private fun emitDone(id: String, error: String?) {
		val obj = JSObject().put("type", "done").put("id", id)
		if (!error.isNullOrBlank()) obj.put("error", error)
		emit(obj)
	}

	private fun speechAudioAttributes(): AudioAttributes =
		AudioAttributes.Builder()
			.setUsage(AudioAttributes.USAGE_ASSISTANT)
			.setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
			.build()

	private fun requestAudioFocus() {
		if (hasFocus) return
		val am = audioManager ?: return
		val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
			.setAudioAttributes(speechAudioAttributes())
			.setOnAudioFocusChangeListener { change ->
				if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
					main.post { stopOnMain(notifyActive = true) }
				}
			}
			.build()
		focusRequest = req
		hasFocus = am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
	}

	private fun abandonAudioFocus() {
		if (!hasFocus) return
		hasFocus = false
		val am = audioManager ?: return
		focusRequest?.let { runCatching { am.abandonAudioFocusRequest(it) } }
		focusRequest = null
	}

	companion object {
		private const val IDLE_UNLOAD_MS = 60_000L
	}
}
