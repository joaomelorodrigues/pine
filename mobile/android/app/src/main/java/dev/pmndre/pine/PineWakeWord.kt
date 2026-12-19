// On-device wake-word spotter ("Hey Pine" / "Pine") for Android, backed by sherpa-onnx 2.0.4
// KeywordSpotter and native 16 kHz mono AudioRecord capture.
//
// - Opt-in (disabled by default); zero weights are shipped in the APK.
// - Model archive downloads on demand from a pinned HTTPS URL with SHA-256 verification and
//   safe .tar.bz2 extraction into <filesDir>/wake-word/model/.
// - Runs strictly in native Kotlin (Rule 10): the WebView never gets getUserMedia.
// - Open-app V1: listens only while the Activity is resumed, pauses automatically during
//   dictation and Read Aloud, and releases AudioRecord synchronously before handing off to
//   dictation on a trigger (never auto-sent).
package dev.pmndre.pine

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal class PineWakeWord(
	private val context: Context,
	private val onState: (JSObject) -> Unit,
	private val onTriggered: (JSObject) -> Unit,
) {
	private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
	private val rootDir = File(context.filesDir, "wake-word")
	private val modelDir = File(rootDir, "model")
	private val main = Handler(Looper.getMainLooper())
	private val lock = Any()

	private val downloadExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-wake-dl").apply { isDaemon = true }
	}
	private val client = OkHttpClient.Builder()
		.connectTimeout(30, TimeUnit.SECONDS)
		.readTimeout(120, TimeUnit.SECONDS)
		.followRedirects(true)
		.followSslRedirects(false)
		.build()

	private var enabled: Boolean = prefs.getBoolean(PREF_ENABLED, false)
	private var phrase: String = normalizePhrase(prefs.getString(PREF_PHRASE, PHRASE_HEY_PINE))
	private var downloading = false
	private var progress = 0.0
	private var downloadError: String? = null
	private var runtimeError: String? = null
	private var activeCall: Call? = null
	private var downloadCancelled = AtomicBoolean(false)

	private val pauseReasons = LinkedHashSet<String>()
	private var resumeRunnable: Runnable? = null
	private var lastTriggerAt = 0L
	private var disposed = false

	private var captureState = "idle" // "idle" | "starting" | "listening"
	private var captureGen = 0
	private var captureStopFlag: AtomicBoolean? = null
	private var captureThread: Thread? = null
	private var activeRecord: AudioRecord? = null

	private var spotter: KeywordSpotter? = null
	private var spotterPhrase: String? = null

	init {
		pruneStaleStaging()
	}

	fun hasMicPermission(): Boolean =
		ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

	fun statusJson(): JSObject = synchronized(lock) { buildStatusLocked() }

	fun setEnabled(on: Boolean): JSObject {
		var shouldStartDownload = false
		val status = synchronized(lock) {
			if (disposed) return@synchronized buildStatusLocked()
			enabled = on
			runtimeError = null
			if (on) {
				downloadError = null
				savePrefsLocked()
				if (!isInstalledLocked()) {
					shouldStartDownload = !downloading
					if (shouldStartDownload) beginDownloadStateLocked()
				} else {
					syncCaptureLocked()
				}
			} else {
				cancelDownloadLocked()
				clearResumeTimerLocked()
				savePrefsLocked()
				stopCaptureLocked()
			}
			buildStatusLocked()
		}
		emit(status)
		if (shouldStartDownload) launchDownload()
		return status
	}

	fun setPhrase(raw: String?): JSObject {
		val next = normalizePhrase(raw)
		val prevThread: Thread?
		val shouldRestart: Boolean
		synchronized(lock) {
			if (disposed || next == phrase) return buildStatusLocked()
			phrase = next
			runtimeError = null
			savePrefsLocked()
			shouldRestart = enabled && isInstalledLocked() && !downloading && activePauseReasonLocked() == null
			prevThread = stopCaptureLocked()
		}
		joinCaptureThread(prevThread, 500L)
		val status = synchronized(lock) {
			releaseSpotterLocked()
			if (shouldRestart && !disposed) syncCaptureLocked()
			buildStatusLocked()
		}
		emit(status)
		return status
	}

	fun cancelDownload(): JSObject {
		val status = synchronized(lock) {
			cancelDownloadLocked()
			if (!isInstalledLocked()) {
				enabled = false
				savePrefsLocked()
			}
			buildStatusLocked()
		}
		emit(status)
		return status
	}

	fun deleteModel(): JSObject {
		val prevThread = synchronized(lock) {
			cancelDownloadLocked()
			clearResumeTimerLocked()
			enabled = false
			downloadError = null
			runtimeError = null
			savePrefsLocked()
			stopCaptureLocked()
		}
		joinCaptureThread(prevThread, 600L)
		val status = synchronized(lock) {
			releaseSpotterLocked()
			deleteRecursively(modelDir)
			buildStatusLocked()
		}
		emit(status)
		return status
	}

	/**
	 * Pause or resume listening for a lifecycle/audio reason (`dictating`, `speaking`, `hidden`, `sleep`).
	 * When pausing for `dictating`, waits briefly outside the lock so AudioRecord is fully released
	 * before SpeechRecognizer opens the mic.
	 */
	fun setPaused(reason: String, paused: Boolean) {
		var prevThread: Thread? = null
		val status: JSObject? = synchronized(lock) {
			if (disposed) return
			if (paused) {
				clearResumeTimerLocked()
				val added = pauseReasons.add(reason)
				val hadCapture = captureState != "idle" || captureThread != null
				if (!added && !hadCapture) return
				prevThread = stopCaptureLocked()
				buildStatusLocked()
			} else {
				if (!pauseReasons.remove(reason)) return
				if (pauseReasons.isNotEmpty() || !enabled || !isInstalledLocked() || downloading) {
					buildStatusLocked()
				} else {
					val grace = RESUME_GRACE_MS[reason] ?: 250L
					clearResumeTimerLocked()
					val task = Runnable {
						val next = synchronized(lock) {
							resumeRunnable = null
							if (!disposed) syncCaptureLocked()
							buildStatusLocked()
						}
						emit(next)
					}
					resumeRunnable = task
					main.postDelayed(task, grace)
					buildStatusLocked()
				}
			}
		}
		if (paused && reason == "dictating") {
			joinCaptureThread(prevThread, 600L)
		}
		if (status != null) emit(status)
	}

	/** Resume listening on app foreground if previously enabled and mic permission is already granted. */
	fun startIfEnabled() {
		val status = synchronized(lock) {
			if (disposed || !enabled) return
			if (!hasMicPermission()) return
			if (!isInstalledLocked() || downloading) return
			syncCaptureLocked()
			buildStatusLocked()
		}
		emit(status)
	}

	fun shutdown() {
		val prevThread = synchronized(lock) {
			if (disposed) return
			disposed = true
			clearResumeTimerLocked()
			cancelDownloadLocked()
			stopCaptureLocked()
		}
		joinCaptureThread(prevThread, 500L)
		synchronized(lock) {
			releaseSpotterLocked()
		}
		downloadExecutor.shutdownNow()
	}

	private fun buildStatusLocked(): JSObject {
		val installed = isInstalledLocked()
		val modelStatus = when {
			downloading -> "downloading"
			installed -> "installed"
			downloadError != null -> "error"
			else -> "not_installed"
		}
		val installedBytes = if (installed) directorySize(modelDir) else 0L
		val pauseReason = activePauseReasonLocked()
		val err = downloadError ?: runtimeError
		val state = when {
			downloading -> "downloading"
			err != null && !enabled -> "error"
			!enabled -> "off"
			!installed -> "off"
			pauseReason != null -> "paused"
			captureState == "listening" -> "listening"
			else -> "starting"
		}
		return JSObject()
			.put("supported", true)
			.put("enabled", enabled)
			.put("phrase", phrase)
			.put("modelSizeBytes", MODEL_SIZE_BYTES)
			.put("installedBytes", installedBytes)
			.put("license", MODEL_LICENSE)
			.put("modelStatus", modelStatus)
			.put("state", state)
			.apply {
				if (pauseReason != null) put("pauseReason", pauseReason)
				if (downloading) put("progress", progress)
				if (err != null) put("error", err)
			}
	}

	private fun emit(status: JSObject) {
		main.post { onState(status) }
	}

	private fun activePauseReasonLocked(): String? =
		PAUSE_PRIORITY.firstOrNull { it in pauseReasons }

	private fun savePrefsLocked() {
		prefs.edit()
			.putBoolean(PREF_ENABLED, enabled)
			.putString(PREF_PHRASE, phrase)
			.apply()
	}

	private fun isInstalledLocked(): Boolean {
		if (!modelDir.isDirectory || !File(modelDir, READY_MARKER).isFile) return false
		return REQUIRED_FILES.all { rel ->
			val f = File(modelDir, rel)
			f.isFile && f.length() > 0L
		}
	}

	private fun beginDownloadStateLocked() {
		downloading = true
		progress = 0.0
		downloadError = null
		downloadCancelled = AtomicBoolean(false)
	}

	private fun cancelDownloadLocked() {
		downloadCancelled.set(true)
		activeCall?.let { runCatching { it.cancel() } }
		activeCall = null
		downloading = false
		progress = 0.0
	}

	private fun launchDownload() {
		val cancelled = synchronized(lock) { downloadCancelled }
		downloadExecutor.execute {
			val staging = File(rootDir, ".staging-${UUID.randomUUID()}")
			val partFile = File(staging, "download.part")
			val unpackDir = File(staging, "unpacked")
			try {
				staging.mkdirs()
				val digest = downloadAndHash(partFile, cancelled) { downloaded, total ->
					val pct = min(0.85, (downloaded.toDouble() / max(1L, total).toDouble()) * 0.85)
					val status = synchronized(lock) {
						if (!downloading || cancelled.get() || disposed) return@downloadAndHash
						if (pct - progress < 0.02 && pct < 0.85) return@downloadAndHash
						progress = pct
						buildStatusLocked()
					}
					emit(status)
				}
				if (cancelled.get() || disposed) throw CancelledException()
				if (!digest.equals(MODEL_SHA256, ignoreCase = true)) {
					throw IOException("Wake-word model checksum mismatch; download rejected.")
				}

				val extractStatus = synchronized(lock) {
					if (cancelled.get() || disposed) throw CancelledException()
					progress = 0.88
					buildStatusLocked()
				}
				emit(extractStatus)

				unpackDir.mkdirs()
				extractTarBz2Safely(partFile, unpackDir, cancelled)
				if (cancelled.get() || disposed) throw CancelledException()

				for (req in REQUIRED_FILES) {
					val f = File(unpackDir, req)
					if (!f.isFile || f.length() <= 0L) {
						throw IOException("Wake-word archive is missing $req.")
					}
				}
				File(unpackDir, READY_MARKER).writeText("$MODEL_ID\n")

				val finalStatus = synchronized(lock) {
					if (cancelled.get() || disposed) throw CancelledException()
					releaseSpotterLocked()
					deleteRecursively(modelDir)
					if (!unpackDir.renameTo(modelDir)) {
						unpackDir.copyRecursively(modelDir, overwrite = true)
					}
					downloading = false
					activeCall = null
					progress = 1.0
					downloadError = null
					if (enabled) syncCaptureLocked()
					buildStatusLocked()
				}
				emit(finalStatus)
			} catch (_: CancelledException) {
				val st = synchronized(lock) {
					downloading = false
					activeCall = null
					progress = 0.0
					buildStatusLocked()
				}
				emit(st)
			} catch (e: Exception) {
				val st = synchronized(lock) {
					downloading = false
					activeCall = null
					progress = 0.0
					if (!cancelled.get() && !disposed) {
						downloadError = e.message?.take(240) ?: "Wake-word model download failed."
						enabled = false
						savePrefsLocked()
					}
					buildStatusLocked()
				}
				emit(st)
			} finally {
				deleteRecursively(staging)
			}
		}
	}

	private fun downloadAndHash(
		dest: File,
		cancelled: AtomicBoolean,
		onProgress: (Long, Long) -> Unit,
	): String {
		val req = Request.Builder()
			.url(MODEL_URL)
			.header("User-Agent", "pine-android")
			.build()
		val call = client.newCall(req)
		synchronized(lock) { activeCall = call }
		try {
			call.execute().use { res ->
				if (!res.isSuccessful) throw IOException("Download failed (HTTP ${res.code}).")
				val body = res.body
				val contentLength = body.contentLength()
				if (contentLength > MAX_DOWNLOAD_BYTES) {
					throw IOException("Wake-word archive exceeds size limit.")
				}
				val total = if (contentLength > 0L) contentLength else MODEL_SIZE_BYTES
				val md = MessageDigest.getInstance("SHA-256")
				val buf = ByteArray(65536)
				var downloaded = 0L
				body.byteStream().use { input ->
					FileOutputStream(dest).use { out ->
						while (true) {
							if (cancelled.get() || disposed) throw CancelledException()
							val n = input.read(buf)
							if (n <= 0) break
							downloaded += n
							if (downloaded > MAX_DOWNLOAD_BYTES) {
								throw IOException("Wake-word archive exceeds size limit.")
							}
							md.update(buf, 0, n)
							out.write(buf, 0, n)
							onProgress(downloaded, total)
						}
					}
				}
				return md.digest().joinToString("") { "%02x".format(it) }
			}
		} finally {
			synchronized(lock) {
				if (activeCall === call) activeCall = null
			}
		}
	}

	private fun extractTarBz2Safely(archive: File, destDir: File, cancelled: AtomicBoolean) {
		val destCanonical = destDir.canonicalFile
		val basePath = destCanonical.path + File.separator
		var extractedBytes = 0L
		val buf = ByteArray(65536)

		BufferedInputStream(FileInputStream(archive), 65536).use { raw ->
			BZip2CompressorInputStream(raw, true).use { bz2 ->
				TarArchiveInputStream(bz2).use { tar ->
					while (true) {
						if (cancelled.get() || disposed) throw CancelledException()
						val entry = tar.nextEntry ?: break
						if (entry.isSymbolicLink || entry.isLink) {
							throw IOException("Archive contains disallowed link entry: ${entry.name}")
						}
						val rawName = entry.name.replace('\\', '/').trimStart('/')
						if (rawName.isEmpty()) continue
						val stripped = rawName.substringAfter('/', missingDelimiterValue = rawName)
						if (stripped.isEmpty()) continue
						if (stripped.contains("..")) throw IOException("Unsafe archive path: $stripped")
						if (entry.isDirectory) continue
						if (stripped !in REQUIRED_FILES) continue

						val outFile = File(destCanonical, stripped).canonicalFile
						if (!outFile.path.startsWith(basePath)) {
							throw IOException("Archive path escaped destination directory.")
						}
						outFile.parentFile?.mkdirs()
						FileOutputStream(outFile).use { out ->
							while (true) {
								if (cancelled.get() || disposed) throw CancelledException()
								val n = tar.read(buf)
								if (n <= 0) break
								extractedBytes += n
								if (extractedBytes > MAX_UNPACKED_BYTES) {
									throw IOException("Wake-word model exceeded maximum unpacked size.")
								}
								out.write(buf, 0, n)
							}
						}
					}
				}
			}
		}
	}

	private fun ensureSpotterLocked(): KeywordSpotter {
		val existing = spotter
		if (existing != null && spotterPhrase == phrase) return existing
		releaseSpotterLocked()

		val keywordsFile = File(modelDir, "pine-keywords-$phrase.txt")
		keywordsFile.writeText(keywordRulesForPhrase(phrase))

		val threads = max(1, min(2, Runtime.getRuntime().availableProcessors()))
		val config = KeywordSpotterConfig(
			featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
			modelConfig = OnlineModelConfig(
				transducer = OnlineTransducerModelConfig(
					encoder = File(modelDir, ENCODER_FILE).absolutePath,
					decoder = File(modelDir, DECODER_FILE).absolutePath,
					joiner = File(modelDir, JOINER_FILE).absolutePath,
				),
				tokens = File(modelDir, TOKENS_FILE).absolutePath,
				numThreads = threads,
				debug = false,
				provider = "cpu",
			),
			maxActivePaths = 4,
			keywordsFile = keywordsFile.absolutePath,
			keywordsScore = 1.5f,
			keywordsThreshold = 0.25f,
			numTrailingBlanks = 1,
		)
		val created = KeywordSpotter(assetManager = null, config = config)
		spotter = created
		spotterPhrase = phrase
		return created
	}

	private fun releaseSpotterLocked() {
		runCatching { spotter?.release() }
		spotter = null
		spotterPhrase = null
	}

	private fun syncCaptureLocked() {
		if (disposed || !enabled || !isInstalledLocked() || downloading || activePauseReasonLocked() != null) {
			stopCaptureLocked()
			return
		}
		if (!hasMicPermission()) {
			stopCaptureLocked()
			return
		}
		if (captureThread != null || captureState == "starting") return

		val gen = ++captureGen
		captureState = "starting"
		runtimeError = null
		val stopFlag = AtomicBoolean(false)
		captureStopFlag = stopFlag
		val thread = Thread({ runCaptureLoop(gen, stopFlag) }, "pine-wake-capture").apply {
			isDaemon = true
		}
		captureThread = thread
		thread.start()
	}

	@SuppressLint("MissingPermission")
	private fun runCaptureLoop(gen: Int, stopFlag: AtomicBoolean) {
		var record: AudioRecord? = null
		var stream: OnlineStream? = null
		var triggeredEvent: JSObject? = null
		var fatalError: String? = null

		try {
			val kws = synchronized(lock) {
				if (stopFlag.get() || disposed || gen != captureGen) return
				ensureSpotterLocked()
			}
			val rec = createAudioRecord()
				?: throw IOException("Could not initialize the microphone for wake-word listening.")
			synchronized(lock) {
				if (stopFlag.get() || disposed || gen != captureGen) {
					runCatching { rec.release() }
					return
				}
				activeRecord = rec
			}
			record = rec
			rec.startRecording()

			var curStream = kws.createStream("")
			stream = curStream
			var streamSamples = 0L
			var silentSamples = 0L
			var noiseFloor = MIN_SILENCE_RMS

			val pcm = ShortArray(CHUNK_SAMPLES)
			val floats = FloatArray(CHUNK_SAMPLES)
			var markedListening = false

			while (!stopFlag.get() && !disposed) {
				val n = rec.read(pcm, 0, pcm.size)
				if (n <= 0) {
					if (stopFlag.get() || disposed) break
					if (n == AudioRecord.ERROR_INVALID_OPERATION || n == AudioRecord.ERROR_BAD_VALUE) {
						throw IOException("Microphone capture stopped unexpectedly ($n).")
					}
					continue
				}
				if (!markedListening) {
					markedListening = true
					val st = synchronized(lock) {
						if (gen == captureGen && captureState == "starting") {
							captureState = "listening"
							buildStatusLocked()
						} else null
					}
					if (st != null) emit(st)
				}

				var sumSq = 0.0
				for (i in 0 until n) {
					val v = pcm[i] / 32768f
					floats[i] = v
					sumSq += (v * v).toDouble()
				}
				val rms = sqrt(sumSq / n.toDouble())
				val silenceThreshold = max(MIN_SILENCE_RMS, noiseFloor * 2.2)
				if (rms < silenceThreshold) {
					noiseFloor = max(0.001, noiseFloor * 0.92 + rms * 0.08)
					silentSamples += n
					if (streamSamples >= MIN_STREAM_SAMPLES_BEFORE_RESET && silentSamples >= SILENCE_RESET_SAMPLES) {
						curStream.release()
						curStream = kws.createStream("")
						stream = curStream
						streamSamples = 0L
						silentSamples = 0L
					}
				} else {
					silentSamples = 0L
					noiseFloor = min(MAX_NOISE_FLOOR, noiseFloor * 0.998 + rms * 0.002)
					if (streamSamples >= HARD_STREAM_RESET_SAMPLES) {
						curStream.release()
						curStream = kws.createStream("")
						stream = curStream
						streamSamples = 0L
					}
				}

				val feed = if (n == floats.size) floats else floats.copyOf(n)
				curStream.acceptWaveform(feed, SAMPLE_RATE)
				streamSamples += n

				var matched: String? = null
				while (kws.isReady(curStream)) {
					kws.decode(curStream)
					val kw = kws.getResult(curStream).keyword.trim()
					if (kw.isNotEmpty()) {
						kws.reset(curStream)
						matched = kw
						break
					}
				}

				if (matched != null) {
					val now = System.currentTimeMillis()
					val acceptedPhrase: String? = synchronized(lock) {
						if (gen != captureGen || !enabled || disposed) null
						else if (now - lastTriggerAt < COOLDOWN_MS) null
						else {
							lastTriggerAt = now
							phrase
						}
					}
					if (acceptedPhrase == null) {
						curStream.release()
						curStream = kws.createStream("")
						stream = curStream
						streamSamples = 0L
						silentSamples = 0L
						continue
					}
					triggeredEvent = JSObject()
						.put("phrase", acceptedPhrase)
						.put("keyword", matched)
						.put("at", now)
					break
				}
			}
		} catch (e: Exception) {
			if (!stopFlag.get() && !disposed) {
				fatalError = e.message?.take(240) ?: "Wake-word listening failed."
			}
		} finally {
			// Always release AudioRecord and OnlineStream BEFORE notifying the plugin/UI so
			// SpeechRecognizer can claim the microphone immediately on a wake trigger.
			runCatching { record?.stop() }
			runCatching { record?.release() }
			runCatching { stream?.release() }

			val postStatus: JSObject? = synchronized(lock) {
				if (activeRecord === record) activeRecord = null
				if (captureThread === Thread.currentThread()) captureThread = null
				if (captureStopFlag === stopFlag) captureStopFlag = null
				if (gen == captureGen) {
					captureState = "idle"
					if (fatalError != null && !disposed) {
						runtimeError = fatalError
						enabled = false
						savePrefsLocked()
					} else if (triggeredEvent != null && !disposed && enabled) {
						clearResumeTimerLocked()
						val task = Runnable {
							val next = synchronized(lock) {
								resumeRunnable = null
								if (!disposed) syncCaptureLocked()
								buildStatusLocked()
							}
							emit(next)
						}
						resumeRunnable = task
						main.postDelayed(task, COOLDOWN_MS)
					}
					buildStatusLocked()
				} else null
			}
			if (postStatus != null) emit(postStatus)
			if (triggeredEvent != null) {
				val ev = triggeredEvent
				main.post { onTriggered(ev) }
			}
		}
	}

	@SuppressLint("MissingPermission")
	private fun createAudioRecord(): AudioRecord? {
		val minBuf = AudioRecord.getMinBufferSize(
			SAMPLE_RATE,
			AudioFormat.CHANNEL_IN_MONO,
			AudioFormat.ENCODING_PCM_16BIT,
		)
		if (minBuf <= 0) return null
		val bufferSize = max(minBuf * 2, CHUNK_SAMPLES * 4)
		for (source in intArrayOf(MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)) {
			val rec = runCatching {
				AudioRecord(
					source,
					SAMPLE_RATE,
					AudioFormat.CHANNEL_IN_MONO,
					AudioFormat.ENCODING_PCM_16BIT,
					bufferSize,
				)
			}.getOrNull() ?: continue
			if (rec.state == AudioRecord.STATE_INITIALIZED) return rec
			runCatching { rec.release() }
		}
		return null
	}

	private fun stopCaptureLocked(): Thread? {
		captureGen += 1
		captureStopFlag?.set(true)
		captureStopFlag = null
		val rec = activeRecord
		activeRecord = null
		if (rec != null) {
			runCatching { rec.stop() }
		}
		val thread = captureThread
		captureThread = null
		captureState = "idle"
		return thread
	}

	private fun joinCaptureThread(thread: Thread?, waitMs: Long) {
		if (waitMs > 0L && thread != null && thread !== Thread.currentThread()) {
			runCatching { thread.join(waitMs) }
		}
	}

	private fun clearResumeTimerLocked() {
		resumeRunnable?.let { main.removeCallbacks(it) }
		resumeRunnable = null
	}

	private fun pruneStaleStaging() {
		if (!rootDir.isDirectory) return
		val children = rootDir.listFiles() ?: return
		for (child in children) {
			if (child.name.startsWith(".staging-")) {
				deleteRecursively(child)
			}
		}
	}

	private fun directorySize(dir: File): Long {
		var sum = 0L
		val stack = ArrayDeque<File>()
		stack.add(dir)
		while (stack.isNotEmpty()) {
			val cur = stack.removeLast()
			val files = cur.listFiles() ?: continue
			for (f in files) {
				if (f.isDirectory) stack.add(f) else sum += f.length()
			}
		}
		return sum
	}

	private fun deleteRecursively(file: File) {
		if (!file.exists()) return
		runCatching { file.deleteRecursively() }
	}

	private class CancelledException : Exception()

	companion object {
		private const val PREFS_NAME = "pine_wake_word"
		private const val PREF_ENABLED = "enabled"
		private const val PREF_PHRASE = "phrase"
		private const val READY_MARKER = ".ready"

		const val PHRASE_HEY_PINE = "hey-pine"
		const val PHRASE_PINE = "pine"

		private const val MODEL_ID = "kws-zh-en-3m-2025-12-20"
		private const val MODEL_LICENSE = "Apache-2.0"
		private const val MODEL_URL =
			"https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2"
		private const val MODEL_SHA256 =
			"68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6"
		private const val MODEL_SIZE_BYTES = 32_885_699L
		private const val MAX_DOWNLOAD_BYTES = 60L * 1024L * 1024L
		private const val MAX_UNPACKED_BYTES = 80L * 1024L * 1024L

		private const val ENCODER_FILE = "encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx"
		private const val DECODER_FILE = "decoder-epoch-13-avg-2-chunk-16-left-64.onnx"
		private const val JOINER_FILE = "joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx"
		private const val TOKENS_FILE = "tokens.txt"
		private val REQUIRED_FILES = setOf(ENCODER_FILE, DECODER_FILE, JOINER_FILE, TOKENS_FILE)

		private const val SAMPLE_RATE = 16_000
		private const val CHUNK_SAMPLES = 1_600 // 100 ms
		private const val COOLDOWN_MS = 2_000L
		private const val SILENCE_RESET_SAMPLES = 40_000L // 2.5 s
		private const val MIN_STREAM_SAMPLES_BEFORE_RESET = 160_000L // 10 s
		private const val HARD_STREAM_RESET_SAMPLES = 1_920_000L // 120 s
		private const val MIN_SILENCE_RMS = 0.005
		private const val MAX_NOISE_FLOOR = 0.03

		private val PAUSE_PRIORITY = listOf("sleep", "dictating", "speaking", "hidden")
		private val RESUME_GRACE_MS = mapOf(
			"dictating" to 350L,
			"speaking" to 450L,
			"hidden" to 150L,
			"sleep" to 600L,
		)

		fun normalizePhrase(raw: String?): String =
			if (raw == PHRASE_PINE) PHRASE_PINE else PHRASE_HEY_PINE

		fun keywordRulesForPhrase(phrase: String): String =
			if (phrase == PHRASE_PINE) {
				"P AY1 N :1.5 #0.06 @PINE\nHH EY1 P AY1 N :2.5 #0.10 @PINE\n"
			} else {
				"HH EY1 P AY1 N :2.5 #0.10 @HEY_PINE\nEY1 P AY1 N :2.2 #0.14 @HEY_PINE\nEH1 P AY1 N :2.2 #0.14 @HEY_PINE\n"
			}
	}
}
