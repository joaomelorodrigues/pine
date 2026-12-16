package dev.pmndre.pine

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Unified 16 kHz mono PCM16 full-duplex audio pipeline for Android Voice Mode (API 33+).
 *
 * Keeps a single [AudioRecord] open in [MediaRecorder.AudioSource.VOICE_COMMUNICATION] with
 * hardware [AcousticEchoCanceler] + [AudioManager.MODE_IN_COMMUNICATION] for the whole Voice Mode
 * session so there is zero microphone contention between TTS barge-in VAD and `SpeechRecognizer`:
 *
 * - Every captured 20 ms frame feeds a 1.0 s [PcmRingBuffer].
 * - While TTS is playing (`PineSpeech`), frames feed Silero VAD ([BargeInDetector]) with adaptive
 *   headset vs speakerphone thresholds and residual-echo gating.
 * - On confirmed vocal barge-in, TTS stops natively in <10 ms and the onset sample index (with
 *   200 ms pre-roll) is saved so the next [attachSttSink] replays the opening syllables contiguously
 *   into `SpeechRecognizer` (`EXTRA_AUDIO_SOURCE`) without losing a word.
 * - Pluggable [PcmConsumer] hooks allow Phase 4 wake-word KWS (`sherpa-onnx`) to share this exact
 *   16 kHz stream.
 */
internal class PineAudioPipeline(private val context: Context) {
	fun interface PcmConsumer {
		fun onPcm16(pcm16: ByteArray, length: Int)
	}

	private class SttSink(
		val out: OutputStream,
		val meter: PineSoundMeter.StreamingMeter,
		val onBars: (IntArray) -> Unit,
		var preRollPending: Boolean,
	) {
		val closed = AtomicBoolean(false)

		fun close() {
			if (!closed.compareAndSet(false, true)) return
			runCatching { out.close() }
		}
	}

	private val main = Handler(Looper.getMainLooper())
	private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
	private val stateLock = Any()
	private val ringBuffer = PcmRingBuffer(PcmRingBuffer.DEFAULT_CAPACITY_SAMPLES)
	private val extraConsumers = CopyOnWriteArrayList<PcmConsumer>()

	@Volatile
	private var cachedVadTemplate: SileroVad? = null

	@Volatile
	var isActive: Boolean = false
		private set

	@Volatile
	var aecAvailable: Boolean = false
		private set

	@Volatile
	private var running = false

	private var captureThread: Thread? = null
	private var recorder: AudioRecord? = null
	private var aec: AcousticEchoCanceler? = null
	private var noiseSuppressor: NoiseSuppressor? = null
	private var detector: BargeInDetector? = null
	private var onBargeInCallback: (() -> Unit)? = null
	private var sttSink: SttSink? = null
	private var bargeInEnabled = true
	private var bargeInFromSample = -1L
	private var bargeInAtMs = 0L
	private var previousAudioMode: Int? = null
	private var deviceCallback: AudioDeviceCallback? = null

	/** Start the persistent full-duplex 16 kHz audio pipeline (API 33+ only). */
	fun startSession(bargeInEnabled: Boolean = true, onBargeIn: () -> Unit): Boolean {
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
		if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			return false
		}
		synchronized(stateLock) {
			this.bargeInEnabled = bargeInEnabled
			this.onBargeInCallback = onBargeIn
			if (isActive && running) {
				detector?.setEnabled(bargeInEnabled)
				return true
			}
		}

		val vad = loadVad() ?: return false
		return startCaptureApi33(vad, bargeInEnabled, onBargeIn)
	}

	/** Stop the full-duplex pipeline and restore normal system audio routing. */
	fun stopSession() {
		val threadToJoin: Thread?
		val recToStop: AudioRecord?
		val aecToRelease: AcousticEchoCanceler?
		val nsToRelease: NoiseSuppressor?
		val sinkToClose: SttSink?
		synchronized(stateLock) {
			if (!isActive && !running && captureThread == null) return
			isActive = false
			running = false
			aecAvailable = false
			threadToJoin = captureThread
			captureThread = null
			recToStop = recorder
			recorder = null
			aecToRelease = aec
			aec = null
			nsToRelease = noiseSuppressor
			noiseSuppressor = null
			sinkToClose = sttSink
			sttSink = null
			detector?.resetAll()
			detector = null
			onBargeInCallback = null
			bargeInFromSample = -1L
			bargeInAtMs = 0L
			ringBuffer.clear()
		}

		sinkToClose?.close()
		runCatching { recToStop?.stop() }
		if (threadToJoin != null && Thread.currentThread() !== threadToJoin) {
			runCatching { threadToJoin.join(350L) }
		}
		runCatching { aecToRelease?.release() }
		runCatching { nsToRelease?.release() }
		runCatching { recToStop?.release() }
		restoreAudioRouting()
	}

	fun setBargeInEnabled(enabled: Boolean) {
		synchronized(stateLock) {
			bargeInEnabled = enabled
			detector?.setEnabled(enabled)
		}
	}

	/** Called by [PineSpeech] when TTS audio starts playing through the communication track. */
	fun onTtsPlaybackStart() {
		synchronized(stateLock) {
			if (!isActive) return
			detector?.onPlaybackStart()
		}
	}

	/** Called by [PineSpeech] with the RMS (0..1) of the PCM slice currently playing on speaker. */
	fun onTtsPlaybackRms(rms: Float) {
		synchronized(stateLock) {
			if (!isActive) return
			detector?.onPlaybackRms(rms)
		}
	}

	/** Called by [PineSpeech] when TTS playback finishes or is stopped. */
	fun onTtsPlaybackStop() {
		synchronized(stateLock) {
			detector?.onPlaybackStop()
		}
	}

	/**
	 * Attach a live `SpeechRecognizer` pipe to the running capture loop. If a recent vocal barge-in
	 * occurred, the ring buffer is replayed from its onset sample contiguously before live frames.
	 */
	fun attachSttSink(
		outStream: OutputStream,
		onBars: (IntArray) -> Unit,
		usePreRoll: Boolean = true,
	): AutoCloseable? {
		val sink = SttSink(
			out = outStream,
			meter = PineSoundMeter.StreamingMeter(SileroVad.SAMPLE_RATE),
			onBars = onBars,
			preRollPending = usePreRoll,
		)
		val previous: SttSink?
		synchronized(stateLock) {
			if (!isActive || !running) {
				sink.close()
				return null
			}
			previous = sttSink
			sttSink = sink
		}
		previous?.close()
		return AutoCloseable {
			synchronized(stateLock) {
				if (sttSink === sink) sttSink = null
			}
			sink.close()
		}
	}

	fun addPcmConsumer(consumer: PcmConsumer) {
		extraConsumers.addIfAbsent(consumer)
	}

	fun removePcmConsumer(consumer: PcmConsumer) {
		extraConsumers.remove(consumer)
	}

	private fun loadVad(): SileroVad? {
		cachedVadTemplate?.let { return it.newSession() }
		return try {
			val bytes = context.assets.open(VAD_ASSET_NAME).use { it.readBytes() }
			val template = SileroVad.fromSafetensors(bytes)
			cachedVadTemplate = template
			template.newSession()
		} catch (e: Exception) {
			Log.w(TAG, "Could not load $VAD_ASSET_NAME; falling back to half-duplex", e)
			null
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	@SuppressLint("MissingPermission")
	private fun startCaptureApi33(vad: SileroVad, bargeIn: Boolean, onBargeIn: () -> Unit): Boolean {
		val rate = SileroVad.SAMPLE_RATE
		val minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
		if (minBuf <= 0) return false

		configureAudioRouting()

		val rec = try {
			AudioRecord(
				MediaRecorder.AudioSource.VOICE_COMMUNICATION,
				rate,
				AudioFormat.CHANNEL_IN_MONO,
				AudioFormat.ENCODING_PCM_16BIT,
				maxOf(minBuf * 2, 4096),
			)
		} catch (e: Exception) {
			Log.w(TAG, "AudioRecord(VOICE_COMMUNICATION) failed", e)
			restoreAudioRouting()
			return false
		}
		if (rec.state != AudioRecord.STATE_INITIALIZED) {
			runCatching { rec.release() }
			restoreAudioRouting()
			return false
		}

		val echoCanceler = if (AcousticEchoCanceler.isAvailable()) {
			runCatching {
				AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }
			}.getOrNull()
		} else {
			null
		}
		val ns = if (NoiseSuppressor.isAvailable()) {
			runCatching {
				NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true }
			}.getOrNull()
		} else {
			null
		}

		try {
			rec.startRecording()
		} catch (e: Exception) {
			Log.w(TAG, "AudioRecord.startRecording failed", e)
			runCatching { echoCanceler?.release() }
			runCatching { ns?.release() }
			runCatching { rec.release() }
			restoreAudioRouting()
			return false
		}

		val det = BargeInDetector(vad).apply {
			setEnabled(bargeIn)
			setHeadset(isHeadsetConnected())
		}

		val thread = Thread({
			runCatching { Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO) }
			captureLoop(rec, det)
		}, "pine-audio-pipeline").apply {
			isDaemon = true
		}

		synchronized(stateLock) {
			recorder = rec
			aec = echoCanceler
			noiseSuppressor = ns
			detector = det
			onBargeInCallback = onBargeIn
			bargeInEnabled = bargeIn
			bargeInFromSample = -1L
			bargeInAtMs = 0L
			ringBuffer.clear()
			aecAvailable = echoCanceler?.enabled == true
			running = true
			isActive = true
			captureThread = thread
		}
		thread.start()
		Log.i(TAG, "Full-duplex started (aec=${echoCanceler?.enabled == true}, ns=${ns?.enabled == true}, headset=${isHeadsetConnected()})")
		return true
	}

	private fun captureLoop(rec: AudioRecord, det: BargeInDetector) {
		val buf = ByteArray(FRAME_BYTES) // 20 ms = 320 samples at 16 kHz mono PCM16
		while (running) {
			val n = try {
				rec.read(buf, 0, buf.size)
			} catch (_: Exception) {
				break
			}
			if (n <= 0) {
				if (!running) break
				continue
			}

			var sinkToWrite: SttSink?
			var payloadToWrite: ByteArray? = null
			var payloadLen = 0
			var absEndSample: Long
			var bargeInTrigger: BargeInDetector.Trigger? = null
			var bargeInHandler: (() -> Unit)? = null

			synchronized(stateLock) {
				if (!running) return
				ringBuffer.write(buf, n)
				absEndSample = ringBuffer.totalSamplesWritten

				sinkToWrite = sttSink
				val sink = sinkToWrite
				if (sink != null && !sink.closed.get()) {
					if (sink.preRollPending) {
						sink.preRollPending = false
						val freshPreRoll = bargeInFromSample >= 0L &&
							(SystemClock.elapsedRealtime() - bargeInAtMs) <= PRE_ROLL_TTL_MS
						if (freshPreRoll) {
							val preRoll = ringBuffer.readFrom(bargeInFromSample)
							bargeInFromSample = -1L
							payloadToWrite = preRoll
							payloadLen = preRoll.size
							Log.i(TAG, "Replaying pre-roll: ${preRoll.size} bytes (${preRoll.size / 32} ms)")
						} else {
							bargeInFromSample = -1L
							payloadToWrite = buf
							payloadLen = n
						}
					} else {
						payloadToWrite = buf
						payloadLen = n
					}
				} else {
					// No STT active: run barge-in VAD while TTS is playing.
					val hit = det.processPcm16(buf, n, absEndSample)
					if (hit != null) {
						bargeInFromSample = hit.fromSample
						bargeInAtMs = SystemClock.elapsedRealtime()
						bargeInTrigger = hit
						bargeInHandler = onBargeInCallback
					}
				}
			}

			val sink = sinkToWrite
			val data = payloadToWrite
			if (sink != null && data != null && payloadLen > 0) {
				try {
					sink.out.write(data, 0, payloadLen)
					sink.meter.addPcm16(buf, n) { bars -> sink.onBars(bars) }
				} catch (_: IOException) {
					synchronized(stateLock) {
						if (sttSink === sink) sttSink = null
					}
					sink.close()
				}
			}

			if (extraConsumers.isNotEmpty()) {
				for (consumer in extraConsumers) {
					runCatching { consumer.onPcm16(buf, n) }
				}
			}

			val hit = bargeInTrigger
			if (hit != null) {
				Log.i(TAG, "Barge-in triggered (prob=${"%.2f".format(hit.peakProb)}, rms=${"%.3f".format(hit.rms)})")
				runCatching { bargeInHandler?.invoke() }
			}
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun configureAudioRouting() {
		val am = audioManager ?: return
		if (previousAudioMode == null) {
			previousAudioMode = am.mode
		}
		runCatching { am.mode = AudioManager.MODE_IN_COMMUNICATION }
		selectCommunicationDevice(am)
		if (deviceCallback == null) {
			val cb = object : AudioDeviceCallback() {
				override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
					if (!isActive) return
					selectCommunicationDevice(am)
					synchronized(stateLock) { detector?.setHeadset(isHeadsetConnected()) }
				}

				override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
					if (!isActive) return
					selectCommunicationDevice(am)
					synchronized(stateLock) { detector?.setHeadset(isHeadsetConnected()) }
				}
			}
			deviceCallback = cb
			runCatching { am.registerAudioDeviceCallback(cb, main) }
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun selectCommunicationDevice(am: AudioManager) {
		val available = runCatching { am.availableCommunicationDevices }.getOrNull().orEmpty()
		if (available.isEmpty()) return
		// Prefer wired/USB/Bluetooth headsets when attached; otherwise force built-in loudspeaker so
		// MODE_IN_COMMUNICATION never routes Voice Mode TTS to the quiet phone earpiece.
		val preferred = available.firstOrNull { isWiredHeadset(it.type) }
			?: available.firstOrNull { isBluetoothCommDevice(it.type) }
			?: available.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
		if (preferred != null) {
			runCatching { am.setCommunicationDevice(preferred) }
		}
	}

	private fun restoreAudioRouting() {
		val am = audioManager ?: return
		deviceCallback?.let { cb ->
			runCatching { am.unregisterAudioDeviceCallback(cb) }
			deviceCallback = null
		}
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
			runCatching { am.clearCommunicationDevice() }
		}
		previousAudioMode?.let { prev ->
			runCatching { am.mode = prev }
			previousAudioMode = null
		}
	}

	private fun isHeadsetConnected(): Boolean {
		val am = audioManager ?: return false
		val outputs = runCatching { am.getDevices(AudioManager.GET_DEVICES_OUTPUTS) }.getOrNull().orEmpty()
		return outputs.any { isWiredHeadset(it.type) || isBluetoothOutput(it.type) }
	}

	companion object {
		private const val TAG = "PineAudioPipeline"
		private const val VAD_ASSET_NAME = "silero_vad_16k.safetensors"
		private const val FRAME_BYTES = 640 // 20 ms at 16 kHz mono PCM16
		private const val PRE_ROLL_TTL_MS = 2_500L

		private fun isWiredHeadset(type: Int): Boolean =
			type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
				type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
				type == AudioDeviceInfo.TYPE_USB_HEADSET

		private fun isBluetoothCommDevice(type: Int): Boolean =
			type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
				(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_HEADSET) ||
				type == AudioDeviceInfo.TYPE_HEARING_AID

		private fun isBluetoothOutput(type: Int): Boolean =
			isBluetoothCommDevice(type) ||
				type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
				(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_SPEAKER)
	}
}
