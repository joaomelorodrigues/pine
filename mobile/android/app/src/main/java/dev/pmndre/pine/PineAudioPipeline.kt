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
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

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
 *   250 ms pre-roll) is saved so the next [attachSttSink] replays the opening syllables contiguously
 *   into `SpeechRecognizer` (`EXTRA_AUDIO_SOURCE`) via a non-blocking bounded writer thread without
 *   ever stalling the capture loop.
 * - Pluggable [PcmConsumer] hooks allow Phase 4 wake-word KWS (`sherpa-onnx`) to share this exact
 *   16 kHz stream.
 */
internal class PineAudioPipeline(private val context: Context) {
	fun interface PcmConsumer {
		fun onPcm16(pcm16: ByteArray, length: Int)
	}

	private class SttSink(
		private val out: OutputStream,
		val meter: PineSoundMeter.StreamingMeter,
		val onBars: (IntArray) -> Unit,
		var preRollPending: Boolean,
		private val onClosed: (SttSink) -> Unit,
	) {
		val closed = AtomicBoolean(false)
		private val queue = ArrayBlockingQueue<ByteArray>(STT_PIPE_QUEUE_CAPACITY)
		private val writerThread = Thread({
			try {
				while (!closed.get()) {
					val chunk = try {
						queue.take()
					} catch (_: InterruptedException) {
						break
					}
					if (chunk === POISON_CHUNK || closed.get()) break
					out.write(chunk)
				}
			} catch (_: IOException) {
				// Pipe closed by SpeechRecognizer or stopInput().
			} finally {
				close()
			}
		}, "pine-stt-pipe-writer").apply {
			isDaemon = true
		}

		init {
			writerThread.start()
		}

		/** Non-blocking enqueue from the capture thread; returns false if the pipe stalled or closed. */
		fun enqueue(data: ByteArray, length: Int): Boolean {
			if (closed.get() || length <= 0) return false
			val copy = if (length == data.size) data.copyOf() else data.copyOf(length)
			if (!queue.offer(copy)) {
				Log.w(TAG, "STT pipe queue saturated; closing stalled sink to keep capture non-blocking")
				close()
				return false
			}
			return true
		}

		fun close() {
			if (!closed.compareAndSet(false, true)) return
			queue.clear()
			queue.offer(POISON_CHUNK)
			runCatching { out.close() }
			writerThread.interrupt()
			onClosed(this)
		}
	}

	private val main = Handler(Looper.getMainLooper())
	private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
	private val sessionLock = Any()
	private val stateLock = Any()
	private val sessionGen = AtomicLong(0L)
	private val teardownExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-audio-teardown").apply { isDaemon = true }
	}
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
	private var deviceCallback: AudioDeviceCallback? = null

	/** Start the persistent full-duplex 16 kHz audio pipeline (API 33+ only). */
	fun startSession(bargeInEnabled: Boolean = true, onBargeIn: () -> Unit): Boolean {
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
		if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			return false
		}
		val myGen = sessionGen.incrementAndGet()
		synchronized(sessionLock) {
			if (sessionGen.get() != myGen) return false
			synchronized(stateLock) {
				this.bargeInEnabled = bargeInEnabled
				this.onBargeInCallback = onBargeIn
				if (isActive && running) {
					detector?.setEnabled(bargeInEnabled)
					return true
				}
			}
			val vad = loadVad() ?: return false
			if (sessionGen.get() != myGen) return false
			return startCaptureApi33(myGen, vad, bargeInEnabled, onBargeIn)
		}
	}

	/** Stop the full-duplex pipeline synchronously and restore normal system audio routing. */
	fun stopSession() {
		sessionGen.incrementAndGet()
		deactivateFastPath()
		synchronized(sessionLock) {
			stopSessionLocked()
		}
	}

	/**
	 * Immediately deactivate capture/sink without blocking the main thread, then finish joining
	 * and releasing hardware handles on the serial teardown executor.
	 */
	fun stopSessionAsync(expectedGen: Long? = null) {
		if (expectedGen != null) {
			if (!sessionGen.compareAndSet(expectedGen, expectedGen + 1L)) return
		} else {
			sessionGen.incrementAndGet()
		}
		deactivateFastPath()
		teardownExecutor.execute {
			synchronized(sessionLock) {
				stopSessionLocked()
			}
		}
	}

	private fun deactivateFastPath() {
		val sinkToClose: SttSink?
		val recToStop: AudioRecord?
		synchronized(stateLock) {
			isActive = false
			running = false
			aecAvailable = false
			sinkToClose = sttSink
			sttSink = null
			recToStop = recorder
			onBargeInCallback = null
		}
		sinkToClose?.close()
		runCatching { recToStop?.stop() }
	}

	private fun stopSessionLocked() {
		val threadToJoin: Thread?
		val recToStop: AudioRecord?
		val aecToRelease: AcousticEchoCanceler?
		val nsToRelease: NoiseSuppressor?
		val sinkToClose: SttSink?
		synchronized(stateLock) {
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
			runCatching { threadToJoin.join(500L) }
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
			onClosed = { closedSink ->
				synchronized(stateLock) {
					if (sttSink === closedSink) sttSink = null
				}
			},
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
	private fun startCaptureApi33(myGen: Long, vad: SileroVad, bargeIn: Boolean, onBargeIn: () -> Unit): Boolean {
		val rate = SileroVad.SAMPLE_RATE
		val minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
		if (minBuf <= 0) return false

		configureAudioRouting()
		if (sessionGen.get() != myGen) {
			restoreAudioRouting()
			return false
		}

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
			val fx = runCatching { AcousticEchoCanceler.create(rec.audioSessionId) }.getOrNull()
			if (fx != null) {
				runCatching { fx.enabled = true }.fold(
					onSuccess = { fx },
					onFailure = {
						runCatching { fx.release() }
						null
					},
				)
			} else {
				null
			}
		} else {
			null
		}
		val ns = if (NoiseSuppressor.isAvailable()) {
			val fx = runCatching { NoiseSuppressor.create(rec.audioSessionId) }.getOrNull()
			if (fx != null) {
				runCatching { fx.enabled = true }.fold(
					onSuccess = { fx },
					onFailure = {
						runCatching { fx.release() }
						null
					},
				)
			} else {
				null
			}
		} else {
			null
		}

		if (sessionGen.get() != myGen) {
			runCatching { echoCanceler?.release() }
			runCatching { ns?.release() }
			runCatching { rec.release() }
			restoreAudioRouting()
			return false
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

		val headsetNow = isHeadsetConnected()
		val det = BargeInDetector(vad).apply {
			setEnabled(bargeIn)
			setHeadset(headsetNow)
		}

		val thread = Thread({
			runCatching { Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO) }
			captureLoop(rec, det, myGen)
		}, "pine-audio-pipeline").apply {
			isDaemon = true
		}

		synchronized(stateLock) {
			if (sessionGen.get() != myGen) {
				runCatching { rec.stop() }
				runCatching { echoCanceler?.release() }
				runCatching { ns?.release() }
				runCatching { rec.release() }
				restoreAudioRouting()
				return false
			}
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
		Log.i(TAG, "Full-duplex started (aec=${echoCanceler?.enabled == true}, ns=${ns?.enabled == true}, headset=$headsetNow)")
		return true
	}

	private fun captureLoop(rec: AudioRecord, det: BargeInDetector, myGen: Long) {
		val buf = ByteArray(FRAME_BYTES) // 20 ms = 320 samples at 16 kHz mono PCM16
		var zeroReads = 0
		try {
			while (running && sessionGen.get() == myGen) {
				val n = try {
					rec.read(buf, 0, buf.size)
				} catch (e: Exception) {
					Log.w(TAG, "AudioRecord.read threw; exiting capture loop", e)
					break
				}
				if (n < 0) {
					if (running && sessionGen.get() == myGen) {
						Log.w(TAG, "AudioRecord.read returned error $n; stopping full-duplex session")
					}
					break
				}
				if (n == 0) {
					if (!running || sessionGen.get() != myGen) break
					if (++zeroReads >= MAX_CONSECUTIVE_ZERO_READS) {
						Log.w(TAG, "AudioRecord.read returned $zeroReads consecutive zeros; stopping capture loop")
						break
					}
					continue
				}
				zeroReads = 0

				var sinkToWrite: SttSink?
				var payloadToWrite: ByteArray? = null
				var payloadLen = 0
				var absEndSample: Long
				var bargeInTrigger: BargeInDetector.Trigger? = null
				var bargeInHandler: (() -> Unit)? = null

				synchronized(stateLock) {
					if (!running || sessionGen.get() != myGen) return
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
					if (sink.enqueue(data, payloadLen)) {
						sink.meter.addPcm16(buf, n) { bars -> sink.onBars(bars) }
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
		} finally {
			// If capture ended unexpectedly (AudioRecord error / dead object), release all hardware
			// handles and restore audio routing cleanly instead of leaking active state.
			if (sessionGen.get() == myGen) {
				stopSessionAsync(expectedGen = myGen)
			}
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun configureAudioRouting() {
		val am = audioManager ?: return
		runCatching { am.mode = AudioManager.MODE_IN_COMMUNICATION }
		selectCommunicationDevice(am)
		synchronized(stateLock) {
			if (deviceCallback == null) {
				val cb = object : AudioDeviceCallback() {
					override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
						if (!isActive) return
						selectCommunicationDevice(am)
						val headsetNow = isHeadsetConnected()
						synchronized(stateLock) { detector?.setHeadset(headsetNow) }
					}

					override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
						if (!isActive) return
						selectCommunicationDevice(am)
						val headsetNow = isHeadsetConnected()
						synchronized(stateLock) { detector?.setHeadset(headsetNow) }
					}
				}
				deviceCallback = cb
				runCatching { am.registerAudioDeviceCallback(cb, main) }
			}
		}
	}

	@RequiresApi(Build.VERSION_CODES.TIRAMISU)
	private fun selectCommunicationDevice(am: AudioManager): AudioDeviceInfo? {
		val available = runCatching { am.availableCommunicationDevices }.getOrNull().orEmpty()
		if (available.isEmpty()) return null
		// Prefer wired/USB/Bluetooth communication headsets when attached; otherwise force built-in
		// loudspeaker so MODE_IN_COMMUNICATION never routes Voice Mode TTS to the quiet earpiece.
		val preferred = available.firstOrNull { isWiredHeadset(it.type) }
			?: available.firstOrNull { isBluetoothCommDevice(it.type) }
			?: available.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
		if (preferred != null) {
			runCatching { am.setCommunicationDevice(preferred) }
		}
		return preferred
	}

	private fun restoreAudioRouting() {
		val am = audioManager ?: return
		val cbToUnregister: AudioDeviceCallback?
		synchronized(stateLock) {
			cbToUnregister = deviceCallback
			deviceCallback = null
		}
		cbToUnregister?.let { cb ->
			runCatching { am.unregisterAudioDeviceCallback(cb) }
		}
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
			runCatching { am.clearCommunicationDevice() }
		}
		// Restore MODE_NORMAL explicitly so overlapping sessions can never leave the phone stuck in
		// MODE_IN_COMMUNICATION, while never clobbering an active cellular call.
		runCatching {
			if (am.mode != AudioManager.MODE_IN_CALL) {
				am.mode = AudioManager.MODE_NORMAL
			}
		}
	}

	private fun isHeadsetConnected(): Boolean {
		val am = audioManager ?: return false
		// Derive headset state from the actual communication output device selected by Android:
		// A2DP-only / BLE-only Bluetooth speakers fall back to built-in speaker in communication mode
		// and MUST keep the speakerphone echo guard active.
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
			val comm = runCatching { am.communicationDevice }.getOrNull()
			if (comm != null) {
				if (comm.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER || comm.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
					return false
				}
				return isWiredHeadset(comm.type) || isBluetoothCommDevice(comm.type)
			}
		}
		val outputs = runCatching { am.getDevices(AudioManager.GET_DEVICES_OUTPUTS) }.getOrNull().orEmpty()
		return outputs.any { isWiredHeadset(it.type) || isBluetoothCommDevice(it.type) }
	}

	companion object {
		private const val TAG = "PineAudioPipeline"
		private const val VAD_ASSET_NAME = "silero_vad_16k.safetensors"
		private const val FRAME_BYTES = 640 // 20 ms at 16 kHz mono PCM16
		private const val PRE_ROLL_TTL_MS = 2_500L
		private const val STT_PIPE_QUEUE_CAPACITY = 64
		private const val MAX_CONSECUTIVE_ZERO_READS = 25
		private val POISON_CHUNK = ByteArray(0)

		private fun isWiredHeadset(type: Int): Boolean =
			type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
				type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
				type == AudioDeviceInfo.TYPE_USB_HEADSET

		private fun isBluetoothCommDevice(type: Int): Boolean =
			type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
				(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_HEADSET) ||
				type == AudioDeviceInfo.TYPE_HEARING_AID
	}
}
