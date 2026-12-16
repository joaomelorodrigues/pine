package dev.pmndre.pine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.sin

class PineVadTest {
	private fun loadRealVad(): SileroVad {
		val candidates = listOf(
			File("../../models/silero_vad_16k.safetensors"),
			File("../models/silero_vad_16k.safetensors"),
			File("mobile/models/silero_vad_16k.safetensors"),
		)
		val file = candidates.firstOrNull { it.exists() }
			?: error("silero_vad_16k.safetensors not found from ${File(".").absolutePath}")
		return SileroVad.fromSafetensors(file.readBytes())
	}

	/** Synthesize a voiced speech-like vowel formant (F0=140Hz + F1=700Hz + F2=1200Hz + F3=2500Hz). */
	private fun syntheticVoicedPcm16(samples: Int, amplitude: Float = 0.35f): ByteArray {
		val out = ByteArray(samples * 2)
		val sr = 16_000.0
		for (i in 0 until samples) {
			val t = i / sr
			// Modulated harmonic stack approximating vowel formants.
			val env = 0.7 + 0.3 * sin(2.0 * PI * 4.0 * t)
			val s = (
				0.40 * sin(2.0 * PI * 140.0 * t) +
					0.35 * sin(2.0 * PI * 280.0 * t) +
					0.25 * sin(2.0 * PI * 700.0 * t) +
					0.20 * sin(2.0 * PI * 1260.0 * t) +
					0.10 * sin(2.0 * PI * 2520.0 * t)
				) * env * amplitude
			val v = (s.coerceIn(-1.0, 1.0) * 32767.0).toInt().toShort()
			out[i * 2] = (v.toInt() and 0xff).toByte()
			out[i * 2 + 1] = ((v.toInt() shr 8) and 0xff).toByte()
		}
		return out
	}

	@Test
	fun sileroVadScoresSilenceNearZero() {
		val vad = loadRealVad()
		val zero = FloatArray(SileroVad.CHUNK_SAMPLES)
		var maxProb = 0f
		repeat(20) {
			val p = vad.step(zero)
			if (p > maxProb) maxProb = p
		}
		assertTrue("Expected silence prob < 0.10, got $maxProb", maxProb < 0.10f)
	}

	@Test
	fun sileroVadResetRestoresCleanState() {
		val vad = loadRealVad()
		val tone = FloatArray(SileroVad.CHUNK_SAMPLES) { i ->
			(0.3 * sin(2.0 * PI * 200.0 * i / 16_000.0)).toFloat()
		}
		val p1 = vad.step(tone)
		vad.step(tone)
		vad.reset()
		val p1AfterReset = vad.step(tone)
		assertEquals(p1, p1AfterReset, 1e-6f)
	}

	@Test
	fun ringBufferTracksWrapAroundAndExactSampleOffsets() {
		val rb = PcmRingBuffer(capacitySamples = 10)
		// Write 6 samples: [0, 1, 2, 3, 4, 5]
		val a = ByteArray(12) { i -> if (i % 2 == 0) (i / 2).toByte() else 0 }
		rb.write(a, a.size)
		assertEquals(6L, rb.totalSamplesWritten)

		// Write 8 more samples: [6..13] -> buffer holds [4..13]
		val b = ByteArray(16) { i -> if (i % 2 == 0) (6 + i / 2).toByte() else 0 }
		rb.write(b, b.size)
		assertEquals(14L, rb.totalSamplesWritten)

		// Request from sample 0 -> clamped to oldest (4) -> returns 10 samples [4..13]
		val full = rb.readFrom(0L)
		assertEquals(20, full.size)
		assertEquals(4, full[0].toInt())
		assertEquals(13, full[18].toInt())

		// Request from sample 11 -> returns 3 samples [11, 12, 13]
		val tail = rb.readFrom(11L)
		assertEquals(6, tail.size)
		assertEquals(11, tail[0].toInt())
		assertEquals(12, tail[2].toInt())
		assertEquals(13, tail[4].toInt())
	}

	@Test
	fun bargeInDetectorRespectsGracePeriodAndDisabledFlag() {
		val vad = loadRealVad()
		val detector = BargeInDetector(vad)
		detector.setHeadset(false)
		detector.onPlaybackStart()
		detector.setEnabled(false)

		val voiced = syntheticVoicedPcm16(16_000, amplitude = 0.5f)
		val disabledHit = detector.processPcm16(voiced, voiced.size, 16_000L)
		assertNull("Disabled detector must never trigger", disabledHit)

		// Now enable, feed only 200 ms (3200 samples < 4000 speaker grace window) -> must not trigger.
		detector.onPlaybackStop()
		detector.setEnabled(true)
		detector.onPlaybackStart()
		val shortVoiced = syntheticVoicedPcm16(3_200, amplitude = 0.5f)
		val graceHit = detector.processPcm16(shortVoiced, shortVoiced.size, 3_200L)
		assertNull("Speaker grace period (250 ms) must suppress early triggers", graceHit)
	}

	@Test
	fun bargeInDetectorIgnoresSilenceDuringTts() {
		val vad = loadRealVad()
		val detector = BargeInDetector(vad)
		detector.setHeadset(false)
		detector.onPlaybackStart()
		detector.onPlaybackRms(0.25f)

		val silence = ByteArray(32_000) // 1.0 s of silence
		val hit = detector.processPcm16(silence, silence.size, 16_000L)
		assertNull("Silence must never trigger barge-in", hit)
	}
}
