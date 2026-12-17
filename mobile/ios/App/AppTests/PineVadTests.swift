import AVFoundation
import Foundation
import XCTest
@testable import App

final class PineVadTests: XCTestCase {
	private func loadBundledVad() throws -> SileroVad {
		let url = try XCTUnwrap(
			Bundle.main.url(forResource: "silero_vad_16k", withExtension: "safetensors"),
			"silero_vad_16k.safetensors must be copied into App.app Resources"
		)
		let data = try Data(contentsOf: url)
		return try SileroVad(safetensors: data)
	}

	private func syntheticVoiced(samples: Int, amplitude: Float = 0.35) -> [Float] {
		var out = [Float](repeating: 0, count: samples)
		let sr = 16_000.0
		for i in 0..<samples {
			let t = Double(i) / sr
			let env = 0.7 + 0.3 * sin(2.0 * .pi * 4.0 * t)
			let s = (
				0.40 * sin(2.0 * .pi * 140.0 * t) +
					0.35 * sin(2.0 * .pi * 280.0 * t) +
					0.25 * sin(2.0 * .pi * 700.0 * t) +
					0.20 * sin(2.0 * .pi * 1260.0 * t) +
					0.10 * sin(2.0 * .pi * 2520.0 * t)
			) * env * Double(amplitude)
			out[i] = Float(max(-1.0, min(1.0, s)))
		}
		return out
	}

	func testSileroVadScoresSilenceNearZero() throws {
		let vad = try loadBundledVad()
		let silence = [Float](repeating: 0, count: SileroVad.chunkSamples)
		var maxProb: Float = 0
		for _ in 0..<20 {
			maxProb = max(maxProb, vad.step(silence))
		}
		XCTAssertLessThan(maxProb, 0.10, "Expected silence prob < 0.10, got \(maxProb)")
	}

	func testSileroVadResetRestoresIdenticalState() throws {
		let vad = try loadBundledVad()
		let tone = (0..<SileroVad.chunkSamples).map { i in
			Float(0.3 * sin(2.0 * .pi * 200.0 * Double(i) / 16_000.0))
		}
		let p1 = vad.step(tone)
		_ = vad.step(tone)
		vad.reset()
		let p1After = vad.step(tone)
		XCTAssertEqual(p1, p1After, accuracy: 1e-6)
	}

	func testFloatRingBufferWrapAroundAndSampleOffsets() {
		let rb = FloatRingBuffer(capacity: 10)
		let a: [Float] = [0, 1, 2, 3, 4, 5]
		a.withUnsafeBufferPointer { rb.write($0.baseAddress!, count: $0.count) }
		XCTAssertEqual(rb.totalSamplesWritten, 6)

		let b: [Float] = [6, 7, 8, 9, 10, 11, 12, 13]
		b.withUnsafeBufferPointer { rb.write($0.baseAddress!, count: $0.count) }
		XCTAssertEqual(rb.totalSamplesWritten, 14)

		let full = rb.readFrom(0)
		XCTAssertEqual(full, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13])

		let tail = rb.readFrom(11)
		XCTAssertEqual(tail, [11, 12, 13])
	}

	func testBargeInDetectorRespectsGracePeriodSilenceAndDisable() throws {
		let vad = try loadBundledVad()
		let detector = BargeInDetector(vad: vad)
		detector.setHeadset(false)
		detector.onPlaybackStart()
		detector.setEnabled(false)

		let voiced = syntheticVoiced(samples: 16_000, amplitude: 0.5)
		let disabledHit = voiced.withUnsafeBufferPointer {
			detector.processFloat($0.baseAddress!, count: $0.count, absoluteEndSample: 16_000)
		}
		XCTAssertNil(disabledHit, "Disabled detector must never trigger")

		detector.onPlaybackStop()
		detector.setEnabled(true)
		detector.onPlaybackStart()
		let shortVoiced = syntheticVoiced(samples: 3_200, amplitude: 0.5)
		let graceHit = shortVoiced.withUnsafeBufferPointer {
			detector.processFloat($0.baseAddress!, count: $0.count, absoluteEndSample: 3_200)
		}
		XCTAssertNil(graceHit, "Speaker grace window (250 ms) must suppress early triggers")

		detector.onPlaybackStop()
		detector.onPlaybackStart()
		detector.onPlaybackRms(0.25)
		let silence = [Float](repeating: 0, count: 16_000)
		let silenceHit = silence.withUnsafeBufferPointer {
			detector.processFloat($0.baseAddress!, count: $0.count, absoluteEndSample: 16_000)
		}
		XCTAssertNil(silenceHit, "Silence must never trigger barge-in")
	}

	func testAudioPipelineGracefulSimulatorLifecycle() async {
		let active = await Task.detached(priority: .userInitiated) {
			let pipeline = PineAudioPipeline()
			// On iOS Simulator without VPIO hardware, startSession may return false or true depending on host audio,
			// but must never crash and stopSession must leave isActive == false.
			_ = pipeline.startSession(bargeInEnabled: true) {}
			pipeline.setBargeInEnabled(false)
			pipeline.setBargeInEnabled(true)
			pipeline.stopSession()
			return pipeline.isActive
		}.value
		XCTAssertFalse(active)
	}

	func testPineG2pNormalizationAndEdgeCases() {
		// NFC normalization: decomposed NFD "cafe\u{0301}" matches precomposed NFC "café"
		let nfc = PineG2p.frenchToCodepoints("café")
		let nfd = PineG2p.frenchToCodepoints("cafe\u{0301}")
		XCTAssertEqual(nfc, nfd)
		XCTAssertFalse(nfc.isEmpty)

		// Punctuation-only produces no sentences
		XCTAssertTrue(PineG2p.frenchToCodepoints("... !? —").isEmpty)

		// Leading-zero decimals in French ("3,05" != "3,5")
		let cp05 = PineG2p.frenchToCodepoints("3,05")
		let cp5 = PineG2p.frenchToCodepoints("3,5")
		XCTAssertFalse(cp05.isEmpty)
		XCTAssertNotEqual(cp05, cp5)
	}

	func testLiveNeuralTtsDownloadAndSynthesis() async throws {
		try XCTSkipUnless(
			ProcessInfo.processInfo.environment["PINE_LIVE_IOS_TTS_TEST"] == "1",
			"Set PINE_LIVE_IOS_TTS_TEST=1 to run live pack download & synthesis"
		)
		let models = PineVoiceModels(onChange: { _ in }, onActiveChanged: { _ in })
		let tts = PineNeuralTts(models: models)
		defer {
			tts.unload()
			models.shutdown()
			_ = try? models.deletePack("piper-fr-siwis")
		}

		let pack = try XCTUnwrap(models.findPack("piper-fr-siwis"))
		if models.installedDir("piper-fr-siwis") == nil {
			_ = try models.startDownload("piper-fr-siwis")
			let deadline = Date().addingTimeInterval(120)
			var status = "downloading"
			var lastErr = ""
			while Date() < deadline {
				let dict = models.statusDict()
				if let list = dict["models"] as? [[String: Any]],
				   let p = list.first(where: { ($0["id"] as? String) == "piper-fr-siwis" }),
				   let s = p["status"] as? String {
					status = s
					if let e = p["error"] as? String { lastErr = e }
					if s == "installed" || s == "error" || s == "not_installed" { break }
				}
				try await Task.sleep(nanoseconds: 250_000_000)
			}
			XCTAssertEqual(status, "installed", "piper-fr-siwis should download, verify SHA-256, and extract (err=\(lastErr))")
		}

		let result = tts.synthesize(
			pack: pack,
			text: "Bonjour, test vocal neural sur simulateur iOS.",
			language: "fr-FR",
			shouldContinue: { true }
		)
		let audio = try XCTUnwrap(result, "PineNeuralTts must synthesize non-nil audio")
		XCTAssertFalse(audio.aborted)
		XCTAssertGreaterThan(audio.samples.count, 8_000)
		XCTAssertEqual(audio.sampleRate, 22_050)
		var sumSq = 0.0
		for s in audio.samples {
			let d = Double(s)
			sumSq += d * d
		}
		let rms = sqrt(sumSq / Double(audio.samples.count))
		XCTAssertGreaterThan(rms, 0.01, "Synthesized audio must be non-silent (rms=\(rms))")

		tts.unload()
		_ = try models.deletePack("piper-fr-siwis")
		XCTAssertNil(models.installedDir("piper-fr-siwis"))
	}
}
