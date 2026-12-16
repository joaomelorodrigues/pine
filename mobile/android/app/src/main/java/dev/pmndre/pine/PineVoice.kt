// On-device dictation for Android: turns what the owner says into text using Android's
// on-device SpeechRecognizer (API 31+), never sending audio off the phone. Mirrors src/tui/voice.ts
// and voice.swift so the page receives the same `voice` events (`ready`, `partial`, `model`, `done`).
package dev.pmndre.pine

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.ModelDownloadListener
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import com.getcapacitor.JSObject
import java.util.Locale

internal class PineVoice(
	private val context: Context,
	private val emit: (JSObject) -> Unit,
) {
	private val main = Handler(Looper.getMainLooper())
	private var recognizer: SpeechRecognizer? = null
	private var sessionId = 0
	private var active = false
	private var stopping = false
	private var lastText = ""
	private var activeLocale = ""
	private var finishTimeout: Runnable? = null

	/** Start listening on the device. Rejects with an owner-facing reason when unavailable. */
	fun start(language: String?, onResult: (String?) -> Unit) {
		main.post {
			if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
				onResult("On-device speech recognition needs Android 12 or newer.")
				return@post
			}
			if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
				onResult("This phone has no on-device speech recognition service. Install Speech Recognition & Synthesis in Settings > System > Languages > Speech, then try again.")
				return@post
			}

			// Replace any running session silently, matching desktop's single active recogniser.
			teardown(notifyDone = false)
			val mine = ++sessionId
			active = true
			stopping = false
			lastText = ""

			val autoSwitch = language.isNullOrBlank()
			val locale = resolveLocale(language)
			activeLocale = locale
			val intent = buildIntent(locale, autoSwitch)

			val rec = try {
				SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
			} catch (e: Exception) {
				active = false
				onResult("Speech recognition could not start on this phone (${e.message ?: "unavailable"}).")
				return@post
			}
			recognizer = rec
			rec.setRecognitionListener(listenerFor(mine))

			// Accepted: progress and errors from here arrive on the `voice` event stream.
			onResult(null)

			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
				checkSupportAndStart(mine, rec, intent, locale, autoSwitch)
			} else {
				startListening(mine, rec, intent)
			}
		}
	}

	/** Stop listening. When `cancel` is true, drop in-flight recognition at once. */
	fun stop(cancel: Boolean, notifyDone: Boolean = false) {
		main.post {
			if (!active) return@post
			if (cancel) {
				teardown(notifyDone = notifyDone)
				return@post
			}
			stopping = true
			val mine = sessionId
			runCatching { recognizer?.stopListening() }
			// Final words arrive shortly after stopListening(); never leave the UI stuck if the service stays silent.
			clearTimeout()
			val timeout = Runnable {
				if (active && sessionId == mine) finish(mine, lastText, null)
			}
			finishTimeout = timeout
			main.postDelayed(timeout, 4_000L)
		}
	}

	/** Release resources when the plugin pauses or is destroyed. */
	fun cancelFromLifecycle() {
		stop(cancel = true, notifyDone = true)
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun checkSupportAndStart(mine: Int, rec: SpeechRecognizer, intent: Intent, locale: String, autoSwitch: Boolean) {
		try {
			rec.checkRecognitionSupport(intent, context.mainExecutor, object : RecognitionSupportCallback {
				override fun onSupportResult(support: RecognitionSupport) {
					if (!active || sessionId != mine) return
					val installed = support.installedOnDeviceLanguages
					val supported = support.supportedOnDeviceLanguages
					pickLanguage(locale, installed)?.let { matched ->
						activeLocale = matched
						startListening(mine, rec, buildIntent(matched, autoSwitch))
						return
					}
					pickLanguage(locale, supported)?.let { matched ->
						activeLocale = matched
						downloadModelAndStart(mine, rec, buildIntent(matched, autoSwitch), matched)
						return
					}
					// If the service reported concrete language lists and neither matches, fail clearly;
					// if both lists are empty (quirky OEM service), fall through and let startListening decide.
					if (installed.isNotEmpty() || supported.isNotEmpty()) {
						finish(mine, "", "This phone has no on-device speech recognition for $locale.")
						return
					}
					startListening(mine, rec, intent)
				}

				override fun onError(error: Int) {
					if (!active || sessionId != mine) return
					// Some providers do not implement checkRecognitionSupport; fall through to startListening.
					startListening(mine, rec, intent)
				}
			})
		} catch (_: Exception) {
			if (active && sessionId == mine) startListening(mine, rec, intent)
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun downloadModelAndStart(mine: Int, rec: SpeechRecognizer, intent: Intent, locale: String) {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			emit(JSObject().put("type", "model").put("state", "downloading"))
			try {
				rec.triggerModelDownload(intent, context.mainExecutor, object : ModelDownloadListener {
					override fun onProgress(completedPercent: Int) {}

					override fun onSuccess() {
						if (!active || sessionId != mine) return
						emit(JSObject().put("type", "model").put("state", "installed"))
						startListening(mine, rec, intent)
					}

					override fun onScheduled() {
						if (!active || sessionId != mine) return
						finish(mine, "", "Android scheduled the on-device speech model download for $locale. Wait a moment, then try again.")
					}

					override fun onError(error: Int) {
						if (!active || sessionId != mine) return
						finish(mine, "", "Android could not download the speech model for $locale. Connect to the network once, then try again.")
					}
				})
			} catch (_: Exception) {
				finish(mine, "", "Android could not download the speech model for $locale. Install it in Settings > System > Languages > Speech, then try again.")
			}
			return
		}
		runCatching { rec.triggerModelDownload(intent) }
		finish(mine, "", "Android started downloading the on-device speech model for $locale. Wait a moment, then try again.")
	}

	private fun startListening(mine: Int, rec: SpeechRecognizer, intent: Intent) {
		if (!active || sessionId != mine) return
		try {
			rec.startListening(intent)
		} catch (e: Exception) {
			finish(mine, "", "The microphone could not be started (${e.message ?: "error"}).")
		}
	}

	private fun listenerFor(mine: Int): RecognitionListener = object : RecognitionListener {
		override fun onReadyForSpeech(params: Bundle?) {
			if (!active || sessionId != mine) return
			emit(JSObject().put("type", "ready"))
		}

		override fun onBeginningOfSpeech() {}
		override fun onRmsChanged(rmsdB: Float) {}
		override fun onBufferReceived(buffer: ByteArray?) {}
		override fun onEndOfSpeech() {}

		override fun onPartialResults(partialResults: Bundle?) {
			if (!active || sessionId != mine) return
			val text = bestText(partialResults)
			if (text.isNotEmpty()) {
				lastText = text
				emit(JSObject().put("type", "partial").put("text", text))
			}
		}

		override fun onResults(results: Bundle?) {
			if (!active || sessionId != mine) return
			val text = bestText(results).ifEmpty { lastText }
			finish(mine, text, null)
		}

		override fun onError(error: Int) {
			if (!active || sessionId != mine) return
			// No speech heard or silence timeout: end cleanly with whatever was already recognised.
			if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
				finish(mine, lastText, null)
				return
			}
			if (stopping && lastText.isNotEmpty()) {
				finish(mine, lastText, null)
				return
			}
			val message = when (error) {
				SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
					"Pine may not use the microphone. Allow Microphone in Settings > Apps > Pine > Permissions, then try again."
				SpeechRecognizer.ERROR_AUDIO ->
					"The microphone could not be started. Close other apps using it and try again."
				SpeechRecognizer.ERROR_RECOGNIZER_BUSY ->
					"Speech recognition is busy right now. Try again in a moment."
				SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
				SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
				-> "This phone has no on-device speech model for $activeLocale. Download it in Settings > System > Languages > Speech, then try again."
				SpeechRecognizer.ERROR_TOO_MANY_REQUESTS ->
					"Speech recognition was started too often. Wait a moment and try again."
				else ->
					"On-device speech recognition stopped (code $error). Try again."
			}
			finish(mine, lastText, if (lastText.isEmpty()) message else null)
		}

		override fun onEvent(eventType: Int, params: Bundle?) {}
	}

	private fun finish(mine: Int, text: String, error: String?) {
		if (!active || sessionId != mine) return
		teardown(notifyDone = false)
		val payload = JSObject().put("type", "done")
		if (text.isNotEmpty()) payload.put("text", text)
		if (!error.isNullOrEmpty()) payload.put("error", error)
		emit(payload)
	}

	private fun teardown(notifyDone: Boolean) {
		clearTimeout()
		val wasActive = active
		active = false
		stopping = false
		val text = lastText
		lastText = ""
		recognizer?.let { rec ->
			runCatching { rec.cancel() }
			runCatching { rec.destroy() }
		}
		recognizer = null
		if (notifyDone && wasActive) {
			val payload = JSObject().put("type", "done")
			if (text.isNotEmpty()) payload.put("text", text)
			emit(payload)
		}
	}

	private fun clearTimeout() {
		finishTimeout?.let { main.removeCallbacks(it) }
		finishTimeout = null
	}

	private fun buildIntent(locale: String, autoSwitch: Boolean): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
		putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
		putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
		putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
		putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
		putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
		if (autoSwitch && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
		}
	}

	companion object {
		private fun bestText(bundle: Bundle?): String {
			val list = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
			return list?.firstOrNull()?.trim().orEmpty()
		}

		private fun resolveLocale(language: String?): String {
			val trimmed = language?.trim().orEmpty()
			if (trimmed.isNotEmpty()) return trimmed.replace('_', '-')
			return Locale.getDefault().toLanguageTag().ifEmpty { "en-US" }
		}

		/**
		 * Map a requested BCP-47 tag (such as `en-FR` when the phone UI is English in France) to
		 * the exact installed/supported language tag the on-device speech engine accepts (such as `en-US`).
		 */
		private fun pickLanguage(wanted: String, available: List<String>): String? {
			if (available.isEmpty()) return null
			val target = wanted.lowercase(Locale.ROOT).replace('_', '-')
			available.firstOrNull { it.lowercase(Locale.ROOT).replace('_', '-') == target }?.let { return it }
			val base = target.substringBefore('-')
			val sameBase = available.filter { it.lowercase(Locale.ROOT).replace('_', '-').substringBefore('-') == base }
			if (sameBase.isEmpty()) return null
			val canonical = if (base == "en") "en-us" else "$base-$base"
			return sameBase.firstOrNull { it.lowercase(Locale.ROOT).replace('_', '-') == canonical } ?: sameBase.first()
		}
	}
}
