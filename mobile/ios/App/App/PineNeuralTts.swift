import Foundation
import SherpaOnnx

/// Thread-safe on-device neural TTS runner backed by sherpa-onnx v2.0.4 (GPL-free).
///
/// Keeps at most one native `SherpaOnnxOfflineTtsWrapper` loaded at a time to bound RAM usage,
/// supports immediate abort via the generation progress callback (for <5 ms vocal barge-in), and
/// returns `nil` on any failure so `PineSpeech` falls back transparently to `AVSpeechSynthesizer`.
final class PineNeuralTts: @unchecked Sendable {
	struct SynthesisResult {
		let samples: [Float]
		let sampleRate: Int
		let packId: String
		let aborted: Bool
	}

	private final class CallbackBox {
		let shouldContinue: () -> Bool
		var aborted = false
		init(shouldContinue: @escaping () -> Bool) { self.shouldContinue = shouldContinue }
	}

	private let models: PineVoiceModels
	private let lock = NSLock()
	private var loadedPackId: String?
	private var engine: SherpaOnnxOfflineTtsWrapper?

	init(models: PineVoiceModels) {
		self.models = models
	}

	func resolvePack(language: String?) -> PineVoiceModels.PackSpec? {
		let activeId = models.activeId
		if activeId == PineVoiceModels.systemId { return nil }
		if let active = models.findPack(activeId),
			models.installedDir(active.id) != nil,
			active.supportsLanguage(language) {
			return active
		}
		if let lang = language, !lang.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			if let fallback = models.installedPacks().first(where: { $0.supportsLanguage(lang) }) {
				return fallback
			}
		}
		return nil
	}

	func synthesize(
		pack: PineVoiceModels.PackSpec,
		text: String,
		language: String?,
		shouldContinue: @escaping () -> Bool
	) -> SynthesisResult? {
		if !shouldContinue() {
			return SynthesisResult(samples: [], sampleRate: 0, packId: pack.id, aborted: true)
		}
		guard let dir = models.installedDir(pack.id) else { return nil }
		guard let tts = ensureLoaded(pack: pack, dir: dir) else { return nil }
		if !shouldContinue() {
			return SynthesisResult(samples: [], sampleRate: 0, packId: pack.id, aborted: true)
		}

		let genConfig = buildGenerationConfig(pack: pack, text: text, language: language)
		let inputText: String
		switch pack.engine {
		case .piper where pack.lexiconFile.isEmpty:
			inputText = ""
			if genConfig.phonemeCodepoints.isEmpty { return nil }
		case .piper:
			inputText = PineG2p.normalizeEnglishForLexicon(text)
		case .supertonic:
			inputText = text
		}

		let box = CallbackBox(shouldContinue: shouldContinue)
		let arg = Unmanaged.passUnretained(box).toOpaque()
		let callback: TtsProgressCallbackWithArg = { _, _, _, rawArg in
			guard let rawArg else { return 1 }
			let state = Unmanaged<CallbackBox>.fromOpaque(rawArg).takeUnretainedValue()
			if state.shouldContinue() { return 1 }
			state.aborted = true
			return 0
		}

		lock.lock()
		guard loadedPackId == pack.id, engine === tts else {
			lock.unlock()
			return nil
		}
		let (samples, sampleRate): ([Float], Int) = autoreleasepool {
			let audio = tts.generateWithConfig(
				text: inputText,
				config: genConfig,
				callback: callback,
				arg: arg
			)
			return (audio.samples, Int(audio.sampleRate))
		}
		lock.unlock()

		if box.aborted || !shouldContinue() {
			return SynthesisResult(samples: [], sampleRate: sampleRate, packId: pack.id, aborted: true)
		}
		guard !samples.isEmpty, sampleRate > 0 else { return nil }
		return SynthesisResult(samples: samples, sampleRate: sampleRate, packId: pack.id, aborted: false)
	}

	func warmUpActive() {
		guard let pack = resolvePack(language: nil), let dir = models.installedDir(pack.id) else { return }
		_ = ensureLoaded(pack: pack, dir: dir)
	}

	func unload() {
		lock.lock()
		engine = nil
		loadedPackId = nil
		lock.unlock()
	}

	private func ensureLoaded(pack: PineVoiceModels.PackSpec, dir: URL) -> SherpaOnnxOfflineTtsWrapper? {
		lock.lock()
		defer { lock.unlock() }
		if loadedPackId == pack.id, let existing = engine { return existing }
		engine = nil
		loadedPackId = nil

		return autoreleasepool {
			let threads = max(2, min(4, ProcessInfo.processInfo.activeProcessorCount))
			var keptPaths = [NSString]()
			func keep(_ path: String) -> String {
				keptPaths.append(path as NSString)
				return path
			}
			var ttsConfig = {
				switch pack.engine {
				case .supertonic:
					let st = sherpaOnnxOfflineTtsSupertonicModelConfig(
						durationPredictor: keep(dir.appendingPathComponent("duration_predictor.int8.onnx").path),
						textEncoder: keep(dir.appendingPathComponent("text_encoder.int8.onnx").path),
						vectorEstimator: keep(dir.appendingPathComponent("vector_estimator.int8.onnx").path),
						vocoder: keep(dir.appendingPathComponent("vocoder.int8.onnx").path),
						ttsJson: keep(dir.appendingPathComponent("tts.json").path),
						unicodeIndexer: keep(dir.appendingPathComponent("unicode_indexer.bin").path),
						voiceStyle: keep(dir.appendingPathComponent("voice.bin").path)
					)
					let modelConfig = sherpaOnnxOfflineTtsModelConfig(numThreads: threads, provider: "cpu", supertonic: st)
					return sherpaOnnxOfflineTtsConfig(model: modelConfig, maxNumSentences: 1, silenceScale: 0.2)
				case .piper:
					let lexicon = pack.lexiconFile.isEmpty ? "" : keep(dir.appendingPathComponent(pack.lexiconFile).path)
					let vits = sherpaOnnxOfflineTtsVitsModelConfig(
						model: keep(dir.appendingPathComponent(pack.modelFile).path),
						lexicon: lexicon,
						tokens: keep(dir.appendingPathComponent("tokens.txt").path)
					)
					let modelConfig = sherpaOnnxOfflineTtsModelConfig(vits: vits, numThreads: threads, provider: "cpu")
					return sherpaOnnxOfflineTtsConfig(model: modelConfig, maxNumSentences: 1, silenceScale: 0.2)
				}
			}()
			let created = withExtendedLifetime(keptPaths) {
				SherpaOnnxOfflineTtsWrapper(config: &ttsConfig)
			}
			guard created.tts != nil else { return nil }
			engine = created
			loadedPackId = pack.id
			return created
		}
	}

	private func buildGenerationConfig(
		pack: PineVoiceModels.PackSpec,
		text: String,
		language: String?
	) -> SherpaOnnxGenerationConfigSwift {
		let baseLang = resolveBaseLang(pack: pack, language: language)
		switch pack.engine {
		case .supertonic:
			return SherpaOnnxGenerationConfigSwift(
				silenceScale: 0.2,
				speed: pack.speed,
				sid: pack.speakerId,
				numSteps: pack.numSteps,
				extra: ["lang": baseLang]
			)
		case .piper:
			if pack.lexiconFile.isEmpty {
				return SherpaOnnxGenerationConfigSwift(
					silenceScale: 0.2,
					speed: pack.speed,
					sid: pack.speakerId,
					phonemeCodepoints: PineG2p.frenchToCodepoints(text)
				)
			}
			return SherpaOnnxGenerationConfigSwift(
				silenceScale: 0.2,
				speed: pack.speed,
				sid: pack.speakerId
			)
		}
	}

	private func resolveBaseLang(pack: PineVoiceModels.PackSpec, language: String?) -> String {
		let raw = language?.trimmingCharacters(in: .whitespacesAndNewlines)
		let candidate = (raw?.isEmpty == false ? raw! : (Locale.preferredLanguages.first ?? "en"))
		let base = candidate.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? "en"
		if pack.languages.contains(base) { return base }
		return pack.languages.first ?? "en"
	}
}
