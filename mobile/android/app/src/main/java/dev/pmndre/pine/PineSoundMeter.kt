package dev.pmndre.pine

import com.getcapacitor.JSArray
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Exact Kotlin port of Pine's 24-band audio spectrum meter (`src/tui/levels.ts`).
 *
 * Computes 24 logarithmically spaced frequency bands from 80 Hz to 8 kHz every 100 ms (`STEP = 0.1 s`)
 * using a Hann-windowed radix-2 FFT, `RANGE = 42 dB`, and `FALL = 56` per 100 ms so Voice Mode bars
 * match `<Sound />` playback everywhere in Pine.
 */
internal object PineSoundMeter {
	const val BANDS = 24
	const val STEP = 0.1
	private const val RANGE = 42.0
	private const val OFFLINE_SILENCE = -72.0
	private const val LIVE_SILENCE = -58.0
	private const val FALL = 56

	data class WavPcm(
		val sampleRate: Int,
		val channels: Int,
		val bitsPerSample: Int,
		val dataOffset: Int,
		val dataLength: Int,
	)

	/** Parse a standard uncompressed PCM WAV file (as written by Android `TextToSpeech.synthesizeToFile`). */
	fun parseWav(bytes: ByteArray): WavPcm? {
		if (bytes.size < 44) return null
		if (ascii(bytes, 0, 4) != "RIFF" || ascii(bytes, 8, 4) != "WAVE") return null
		val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
		var sampleRate = 0
		var channels = 0
		var bitsPerSample = 0
		var audioFormat = 0
		var at = 12
		while (at + 8 <= bytes.size) {
			val id = ascii(bytes, at, 4)
			val chunkSize = bb.getInt(at + 4)
			if (chunkSize < 0) return null
			val bodyStart = at + 8
			if (id == "fmt " && chunkSize >= 16 && bodyStart + chunkSize <= bytes.size) {
				audioFormat = bb.getShort(bodyStart).toInt() and 0xffff
				channels = bb.getShort(bodyStart + 2).toInt() and 0xffff
				sampleRate = bb.getInt(bodyStart + 4)
				bitsPerSample = bb.getShort(bodyStart + 14).toInt() and 0xffff
				if (audioFormat == 0xfffe && chunkSize >= 26) {
					audioFormat = bb.getShort(bodyStart + 24).toInt() and 0xffff
				}
			} else if (id == "data") {
				if (audioFormat != 1 || channels !in 1..2 || sampleRate !in 4000..96000 || bitsPerSample != 16) {
					return null
				}
				val available = max(0, bytes.size - bodyStart)
				val dataLen = if (chunkSize == 0 || chunkSize > available) available else chunkSize
				return WavPcm(sampleRate, channels, bitsPerSample, bodyStart, dataLen - (dataLen % (channels * 2)))
			}
			at = bodyStart + chunkSize + (chunkSize and 1)
		}
		return null
	}

	/**
	 * Offline full-utterance pass matching `Meter.done()` in `src/tui/levels.ts`:
	 * normalises against the exact loudest band across the utterance so quiet and loud voices
	 * animate with identical dynamic range.
	 */
	fun measurePcm16(bytes: ByteArray, offset: Int, length: Int, sampleRate: Int, channels: Int): Array<IntArray> {
		val fft = FftBands(sampleRate)
		val rawRows = ArrayList<DoubleArray>()
		val frameBytes = channels * 2
		val end = min(bytes.size, offset + length)
		var pos = offset
		while (pos + frameBytes <= end) {
			var sum = 0.0
			for (c in 0 until channels) {
				val lo = bytes[pos + c * 2].toInt() and 0xff
				val hi = bytes[pos + c * 2 + 1].toInt()
				val sample = ((hi shl 8) or lo).toShort().toDouble() / 32768.0
				sum += sample
			}
			fft.add(sum / channels)?.let { rawRows.add(it) }
			pos += frameBytes
		}
		fft.flush()?.let { rawRows.add(it) }
		if (rawRows.isEmpty()) return emptyArray()

		var loudest = Double.NEGATIVE_INFINITY
		for (row in rawRows) {
			for (db in row) if (db > loudest) loudest = db
		}
		val out = Array(rawRows.size) { IntArray(BANDS) }
		if (loudest < OFFLINE_SILENCE) return out
		for (r in rawRows.indices) {
			val src = rawRows[r]
			val dst = out[r]
			val prev = if (r > 0) out[r - 1] else null
			for (b in 0 until BANDS) {
				val level = if (src[b] < OFFLINE_SILENCE) {
					0
				} else {
					(max(0.0, min(1.0, (src[b] - loudest) / RANGE + 1.0)) * 255.0).roundToInt()
				}
				val decayed = if (prev != null) max(0, prev[b] - FALL) else 0
				dst[b] = max(level, decayed)
			}
		}
		return out
	}

	/** Real-time 10 Hz streaming 24-band meter for live microphone PCM capture. */
	class StreamingMeter(sampleRate: Int) {
		private val fft = FftBands(sampleRate)
		private val prev = IntArray(BANDS)
		private var loudest = -24.0

		fun addPcm16(buf: ByteArray, length: Int, onRow: (IntArray) -> Unit) {
			var pos = 0
			while (pos + 1 < length) {
				val lo = buf[pos].toInt() and 0xff
				val hi = buf[pos + 1].toInt()
				val sample = ((hi shl 8) or lo).toShort().toDouble() / 32768.0
				pos += 2
				fft.add(sample)?.let { dbRow ->
					var rowMax = Double.NEGATIVE_INFINITY
					for (db in dbRow) if (db > rowMax) rowMax = db
					if (rowMax > loudest) {
						loudest = rowMax
					} else {
						loudest = max(-24.0, loudest - 0.15)
					}
					val out = IntArray(BANDS)
					for (b in 0 until BANDS) {
						val level = if (dbRow[b] < LIVE_SILENCE) {
							0
						} else {
							(max(0.0, min(1.0, (dbRow[b] - loudest) / RANGE + 1.0)) * 255.0).roundToInt()
						}
						val v = max(level, max(0, prev[b] - FALL))
						prev[b] = v
						out[b] = v
					}
					onRow(out)
				}
			}
		}
	}

	fun toJSArray(bars: IntArray): JSArray {
		val arr = JSArray()
		for (v in bars) arr.put(v)
		return arr
	}

	private class FftBands(private val rate: Int) {
		private val size: Int
		private val window: DoubleArray
		private val cosTable: DoubleArray
		private val sinTable: DoubleArray
		private val swap: IntArray
		private val re: DoubleArray
		private val im: DoubleArray
		private val edges: DoubleArray
		private val held: DoubleArray
		private val full: Double
		private var at = 0
		private var row = 0
		private var until: Int

		init {
			var s = 64
			while (s * 2 <= (rate * STEP).toInt()) s *= 2
			size = s
			window = DoubleArray(size) { i -> 0.5 - 0.5 * cos(2.0 * PI * i / size) }
			cosTable = DoubleArray(size / 2) { i -> cos(2.0 * PI * i / size) }
			sinTable = DoubleArray(size / 2) { i -> sin(2.0 * PI * i / size) }
			val bits = (ln(size.toDouble()) / ln(2.0)).roundToInt()
			swap = IntArray(size) { i ->
				var r = 0
				for (b in 0 until bits) r = r or (((i ushr b) and 1) shl (bits - 1 - b))
				r
			}
			re = DoubleArray(size)
			im = DoubleArray(size)
			val low = 80.0
			val high = min(8000.0, rate / 2.0)
			edges = DoubleArray(BANDS + 1) { i ->
				val hz = low * (high / low).pow(i.toDouble() / BANDS)
				hz * size / rate + 0.5
			}
			held = DoubleArray(size)
			full = 1.5 * (size / 4.0) * (size / 4.0)
			until = length(0)
		}

		private fun length(i: Int): Int =
			((i + 1) * rate * STEP).roundToInt() - (i * rate * STEP).roundToInt()

		fun add(sample: Double): DoubleArray? {
			if (at < size) held[at] = sample
			at++
			if (at >= until) return measure()
			return null
		}

		fun flush(): DoubleArray? = if (at > 0) measure() else null

		private fun measure(): DoubleArray {
			for (i in min(at, size) until size) held[i] = 0.0
			for (i in 0 until size) {
				re[swap[i]] = held[i] * window[i]
				im[i] = 0.0
			}
			var half = 1
			while (half < size) {
				val stride = size / (half * 2)
				var start = 0
				while (start < size) {
					for (k in 0 until half) {
						val a = start + k
						val b = a + half
						val wr = cosTable[k * stride]
						val wi = -sinTable[k * stride]
						val tr = re[b] * wr - im[b] * wi
						val ti = re[b] * wi + im[b] * wr
						re[b] = re[a] - tr
						im[b] = im[a] - ti
						re[a] += tr
						im[a] += ti
					}
					start += half * 2
				}
				half *= 2
			}
			val db = DoubleArray(BANDS)
			for (band in 0 until BANDS) {
				val from = edges[band]
				val to = min(edges[band + 1], size / 2.0)
				var power = 0.0
				var k = floor(from).toInt()
				while (k < to) {
					val weight = min((k + 1).toDouble(), to) - max(k.toDouble(), from)
					power += (re[k] * re[k] + im[k] * im[k]) * weight
					k++
				}
				db[band] = if (power > 0.0) 10.0 * log10(power / full) else Double.NEGATIVE_INFINITY
			}
			row++
			at = 0
			until = length(row)
			return db
		}
	}

	private fun ascii(bytes: ByteArray, offset: Int, len: Int): String =
		String(bytes, offset, len, Charsets.US_ASCII)
}
