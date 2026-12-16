package dev.pmndre.pine

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.getcapacitor.JSObject
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * On-device text-to-speech for Android Voice Mode (`TextToSpeech` + `AudioTrack`).
 *
 * - Strictly prefers offline/local voices (`!voice.isNetworkConnectionRequired`) so spoken replies
 *   stay on the device.
 * - Synthesises each queued sentence to a temporary PCM WAV (`synthesizeToFile`), measures its
 *   exact 24-band spectrum (`PineSoundMeter.measurePcm16`, matching `src/tui/levels.ts`), and
 *   streams it through `AudioTrack` while emitting `{ type: "bars", id, bars }` locked to
 *   `AudioTrack.playbackHeadPosition` (falling back seamlessly to `TextToSpeech.speak` if needed).
 * - Requests transient ducking audio focus (`AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`) only while
 *   speaking and abandons it as soon as the queue drains or is stopped.
 */
internal class PineSpeech(
	private val context: Context,
	private val pipeline: PineAudioPipeline? = null,
	private val emit: (JSObject) -> Unit,
) {
	private data class Pending(val id: String, val text: String, val language: String?)

	private val main = Handler(Looper.getMainLooper())
	private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
	private val seq = AtomicInteger(0)
	private val playbackGen = AtomicInteger(0)
	private val playerExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-speech-play").apply { isDaemon = true }
	}

	private var tts: TextToSpeech? = null
	private var ready = false
	private var initFailed = false
	private val queue = ArrayDeque<Pending>()
	private var currentItem: Pending? = null
	private var currentFile: File? = null
	private var speakingDirect = false
	private var activeVoiceKey: String? = null
	private var lastPulseAt = 0L
	private var focusRequest: AudioFocusRequest? = null
	private var hasFocus = false
	private var destroyed = false

	private val trackLock = Any()
	private var activeTrack: AudioTrack? = null

	fun speak(text: String, id: String?, language: String?, flush: Boolean) {
		val clean = text.trim()
		if (clean.isEmpty()) return
		main.post {
			if (destroyed) return@post
			val uttId = id?.trim()?.takeIf { it.isNotEmpty() } ?: "utt-${seq.incrementAndGet()}"
			if (flush) stopOnMain(notifyActive = true)
			if (initFailed) {
				emitDone(uttId, "On-device text-to-speech is not available on this device.")
				return@post
			}
			val item = Pending(uttId, clean, language?.trim()?.takeIf { it.isNotEmpty() })
			queue.addLast(item)
			if (!ready) {
				ensureEngineOnMain()
				return@post
			}
			if (currentItem == null) pumpOnMain()
		}
	}

	fun stop() {
		main.post { stopOnMain(notifyActive = true) }
	}

	/**
	 * Immediately silence active TTS playback from the audio pipeline thread on confirmed vocal
	 * barge-in (<10 ms acoustic cutoff), then clear pending queue and notify the renderer.
	 */
	fun stopImmediateForBargeIn() {
		playbackGen.incrementAndGet()
		stopActiveTrackLocked()
		pipeline?.onTtsPlaybackStop()
		main.post {
			if (destroyed) return@post
			stopOnMain(notifyActive = false)
			emit(JSObject().put("type", "bargeIn"))
		}
	}

	fun stopFromLifecycle() {
		if (Looper.myLooper() == Looper.getMainLooper()) {
			stopOnMain(notifyActive = true)
		} else {
			main.post { stopOnMain(notifyActive = true) }
		}
	}

	fun shutdown() {
		val doShutdown = {
			destroyed = true
			stopOnMain(notifyActive = false)
			val engine = tts
			tts = null
			ready = false
			activeVoiceKey = null
			runCatching { engine?.shutdown() }
			runCatching { playerExecutor.shutdownNow() }
		}
		if (Looper.myLooper() == Looper.getMainLooper()) {
			doShutdown()
		} else {
			main.post { doShutdown() }
		}
	}

	private fun stopActiveTrackLocked() {
		// Pause + stop unblocks WRITE_BLOCKING and silences hardware output immediately without
		// racing AudioTrack.flush() against an active write() or releasing under the player thread.
		synchronized(trackLock) {
			val track = activeTrack
			activeTrack = null
			if (track != null) {
				runCatching { track.pause() }
				runCatching { track.stop() }
			}
		}
	}

	private fun ensureEngineOnMain() {
		if (tts != null || destroyed) return
		val engine = TextToSpeech(context.applicationContext) { status ->
			main.post {
				if (destroyed) return@post
				if (status != TextToSpeech.SUCCESS) {
					initFailed = true
					val pending = queue.toList()
					queue.clear()
					for (item in pending) emitDone(item.id, "On-device text-to-speech could not be initialised.")
					return@post
				}
				val instance = tts ?: return@post
				instance.setAudioAttributes(
					AudioAttributes.Builder()
						.setUsage(AudioAttributes.USAGE_ASSISTANT)
						.setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
						.build(),
				)
				instance.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
					override fun onStart(utteranceId: String?) {
						main.post {
							val cur = currentItem ?: return@post
							if (utteranceId == null || utteranceId != cur.id || !speakingDirect) return@post
							pipeline?.onTtsPlaybackStart()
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
							playerExecutor.execute { playSynthesisedWav(cur, wavFile, gen) }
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
		val engine = tts ?: return
		if (!ready || currentItem != null) return
		while (queue.isNotEmpty()) {
			val item = queue.removeFirst()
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
			if (rc == TextToSpeech.SUCCESS) return
			cleanupCurrentFile()
			if (speakDirectOnMain(item)) return
		}
		abandonAudioFocus()
	}

	private fun speakDirectOnMain(item: Pending): Boolean {
		val engine = tts
		if (engine == null || destroyed || currentItem?.id != item.id) return false
		speakingDirect = true
		runCatching { engine.setAudioAttributes(currentAudioAttributes()) }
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
			main.post {
				if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
			}
			return
		}

		val rows = PineSoundMeter.measurePcm16(bytes, wav.dataOffset, wav.dataLength, wav.sampleRate, wav.channels)
		val channelOut = if (wav.channels == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
		val frameBytes = wav.channels * 2
		val totalFrames = wav.dataLength / frameBytes
		val minBuf = AudioTrack.getMinBufferSize(wav.sampleRate, channelOut, AudioFormat.ENCODING_PCM_16BIT)
		if (minBuf <= 0) {
			main.post {
				if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
			}
			return
		}
		val bufBytes = max(minBuf, wav.sampleRate * frameBytes / 5) // ~200 ms playback buffer
		val track = try {
			AudioTrack.Builder()
				.setAudioAttributes(currentAudioAttributes())
				.setAudioFormat(
					AudioFormat.Builder()
						.setSampleRate(wav.sampleRate)
						.setEncoding(AudioFormat.ENCODING_PCM_16BIT)
						.setChannelMask(channelOut)
						.build(),
				)
				.setBufferSizeInBytes(bufBytes)
				.setTransferMode(AudioTrack.MODE_STREAM)
				.build()
		} catch (_: Exception) {
			main.post {
				if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
			}
			return
		}
		if (track.state != AudioTrack.STATE_INITIALIZED) {
			runCatching { track.release() }
			if (playbackGen.get() == gen) {
				main.post {
					if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
				}
			}
			return
		}
		if (playbackGen.get() != gen) {
			runCatching { track.release() }
			return
		}

		var lastRow = -1
		var startedPlayback = false
		fun emitRowForHead() {
			if (rows.isEmpty() || playbackGen.get() != gen) return
			val head = track.playbackHeadPosition.toLong() and 0xffffffffL
			val row = ((head * 10L) / wav.sampleRate).toInt().coerceIn(0, rows.size - 1)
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
			val canStart = synchronized(trackLock) {
				if (playbackGen.get() != gen || destroyed) {
					false
				} else {
					activeTrack = track
					track.play()
					startedPlayback = true
					true
				}
			}
			if (!canStart) return
			if (playbackGen.get() == gen) {
				pipeline?.onTtsPlaybackStart()
			}
			main.post {
				if (playbackGen.get() != gen || currentItem?.id != item.id) return@post
				emit(JSObject().put("type", "start").put("id", item.id))
			}
			val chunkBytes = max(frameBytes, (wav.sampleRate / 20) * frameBytes) // ~50 ms slices
			var offset = wav.dataOffset
			val end = wav.dataOffset + wav.dataLength
			while (offset < end && playbackGen.get() == gen) {
				val n = min(chunkBytes, end - offset)
				pipeline?.onTtsPlaybackRms(computePcm16Rms(bytes, offset, n))
				val written = track.write(bytes, offset, n, AudioTrack.WRITE_BLOCKING)
				if (written <= 0) break
				offset += written
				emitRowForHead()
			}
			// Drain buffered tail while keeping bars locked to the exact speaker playback head.
			val drainDeadline = System.currentTimeMillis() + max(500L, (bufBytes.toLong() * 1000L) / (wav.sampleRate * frameBytes) + 400L)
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
			if (startedPlayback && playbackGen.get() != gen) {
				pipeline?.onTtsPlaybackStop()
			}
		}

		if (playbackGen.get() == gen) {
			if (playFailed && !startedPlayback) {
				main.post {
					if (playbackGen.get() == gen && currentItem?.id == item.id) speakDirectOnMain(item)
				}
			} else {
				main.post { finishOnMain(item.id, null) }
			}
		}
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
			pipeline?.onTtsPlaybackStop()
			abandonAudioFocus()
		}
	}

	private fun stopOnMain(notifyActive: Boolean) {
		playbackGen.incrementAndGet()
		stopActiveTrackLocked()
		val pending = ArrayList<String>(queue.size + 1)
		currentItem?.let { pending.add(it.id) }
		currentItem = null
		speakingDirect = false
		cleanupCurrentFile()
		while (queue.isNotEmpty()) pending.add(queue.removeFirst().id)
		runCatching { tts?.stop() }
		pipeline?.onTtsPlaybackStop()
		abandonAudioFocus()
		if (notifyActive) {
			for (id in pending) emitDone(id, null)
		}
	}

	private fun currentAudioAttributes(): AudioAttributes {
		val usage = if (pipeline?.isActive == true) {
			AudioAttributes.USAGE_VOICE_COMMUNICATION
		} else {
			AudioAttributes.USAGE_ASSISTANT
		}
		return AudioAttributes.Builder()
			.setUsage(usage)
			.setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
			.build()
	}

	private fun computePcm16Rms(bytes: ByteArray, offset: Int, length: Int): Float {
		val samples = length / 2
		if (samples <= 0) return 0f
		var sum = 0.0
		var i = 0
		while (i < samples) {
			val p = offset + i * 2
			val lo = bytes[p].toInt() and 0xff
			val hi = bytes[p + 1].toInt()
			val s = ((hi shl 8) or lo).toShort() / 32768.0
			sum += s * s
			i++
		}
		return sqrt(sum / samples).toFloat()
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

	private fun requestAudioFocus() {
		if (hasFocus) return
		val am = audioManager ?: return
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
			val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
				.setAudioAttributes(currentAudioAttributes())
				.setOnAudioFocusChangeListener { change ->
					if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
						main.post { stopOnMain(notifyActive = true) }
					}
				}
				.build()
			focusRequest = req
			hasFocus = am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
		} else {
			@Suppress("DEPRECATION")
			hasFocus = am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
		}
	}

	private fun abandonAudioFocus() {
		if (!hasFocus) return
		hasFocus = false
		val am = audioManager ?: return
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
			focusRequest?.let { runCatching { am.abandonAudioFocusRequest(it) } }
			focusRequest = null
		} else {
			@Suppress("DEPRECATION")
			runCatching { am.abandonAudioFocus(null) }
		}
	}
}
