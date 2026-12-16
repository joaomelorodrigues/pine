package dev.pmndre.pine

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.getcapacitor.JSObject
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/**
 * On-device text-to-speech for Android Voice Mode (`TextToSpeech`).
 *
 * - Strictly prefers offline/local voices (`!voice.isNetworkConnectionRequired`) so spoken replies
 *   stay on the device.
 * - Requests transient ducking audio focus (`AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`) only while
 *   speaking and abandons it as soon as the queue drains or is stopped.
 * - Emits `{ type: "start" | "done", id?, error? }` matching desktop's `pine:speech` contract.
 */
internal class PineSpeech(
	private val context: Context,
	private val emit: (JSObject) -> Unit,
) {
	private data class Pending(val id: String, val text: String, val language: String?)

	private val main = Handler(Looper.getMainLooper())
	private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
	private val seq = AtomicInteger(0)

	private var tts: TextToSpeech? = null
	private var ready = false
	private var initFailed = false
	private val queue = ArrayDeque<Pending>()
	private var currentId: String? = null
	private var activeVoiceKey: String? = null
	private var lastPulseAt = 0L
	private var focusRequest: AudioFocusRequest? = null
	private var hasFocus = false
	private var destroyed = false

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
			if (currentId == null) pumpOnMain()
		}
	}

	fun stop() {
		main.post { stopOnMain(notifyActive = true) }
	}

	fun stopFromLifecycle() {
		main.post { stopOnMain(notifyActive = true) }
	}

	fun shutdown() {
		main.post {
			destroyed = true
			stopOnMain(notifyActive = false)
			val engine = tts
			tts = null
			ready = false
			activeVoiceKey = null
			runCatching { engine?.shutdown() }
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
							if (utteranceId == null || utteranceId != currentId) return@post
							lastPulseAt = 0L
							emit(JSObject().put("type", "start").put("id", utteranceId))
						}
					}

					override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
						main.post {
							if (utteranceId == null || utteranceId != currentId) return@post
							val now = System.currentTimeMillis()
							if (now - lastPulseAt < 70L) return@post
							lastPulseAt = now
							emit(JSObject().put("type", "pulse").put("id", utteranceId))
						}
					}

					override fun onDone(utteranceId: String?) {
						main.post { finishOnMain(utteranceId, null) }
					}

					override fun onStop(utteranceId: String?, interrupted: Boolean) {
						main.post { finishOnMain(utteranceId, null) }
					}

					@Deprecated("Deprecated in Java")
					override fun onError(utteranceId: String?) {
						main.post { finishOnMain(utteranceId, "On-device speech synthesis failed.") }
					}

					override fun onError(utteranceId: String?, errorCode: Int) {
						main.post { finishOnMain(utteranceId, "On-device speech synthesis failed ($errorCode).") }
					}
				})
				ready = true
				if (currentId == null) pumpOnMain()
			}
		}
		tts = engine
	}

	private fun pumpOnMain() {
		val engine = tts ?: return
		if (!ready || currentId != null) return
		while (queue.isNotEmpty()) {
			val item = queue.removeFirst()
			applyLocaleAndOfflineVoice(engine, item.language)
			requestAudioFocus()
			currentId = item.id
			val params = Bundle().apply {
				putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, item.id)
				putString(TextToSpeech.Engine.KEY_FEATURE_NETWORK_SYNTHESIS, "false")
			}
			val rc = runCatching { engine.speak(item.text, TextToSpeech.QUEUE_FLUSH, params, item.id) }.getOrDefault(TextToSpeech.ERROR)
			if (rc == TextToSpeech.SUCCESS) return
			currentId = null
			emitDone(item.id, "Could not start on-device text-to-speech.")
		}
		abandonAudioFocus()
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
		if (utteranceId == null || utteranceId != currentId) return
		currentId = null
		emitDone(utteranceId, error)
		if (queue.isNotEmpty()) {
			pumpOnMain()
		} else {
			abandonAudioFocus()
		}
	}

	private fun stopOnMain(notifyActive: Boolean) {
		val pending = ArrayList<String>(queue.size + 1)
		currentId?.let { pending.add(it) }
		currentId = null
		while (queue.isNotEmpty()) pending.add(queue.removeFirst().id)
		runCatching { tts?.stop() }
		abandonAudioFocus()
		if (notifyActive) {
			for (id in pending) emitDone(id, null)
		}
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
				.setAudioAttributes(
					AudioAttributes.Builder()
						.setUsage(AudioAttributes.USAGE_ASSISTANT)
						.setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
						.build(),
				)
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
