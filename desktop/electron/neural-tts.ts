// On-device neural TTS runner for the desktop app, backed by sherpa-onnx-node v2.0.4 (GPL-free).
//
// Keeps at most one OfflineTts instance loaded at a time to bound RAM usage, serialises native
// calls off the Electron main event loop via OfflineTts.createAsync / generateAsync, supports
// immediate abort via the onProgress callback, and degrades silently to null if the native addon
// is unavailable or synthesis fails so DesktopSpeaker falls back cleanly to system TTS.
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { frenchToCodepoints, normalizeEnglishForLexicon } from "./g2p.ts";
import { packSupportsLanguage, SYSTEM_VOICE_ID, type VoiceModelManager, type VoicePackSpec } from "./voice-models.ts";

export interface NeuralTtsResult {
	samples: Float32Array;
	sampleRate: number;
	packId: string;
	synthMs: number;
	aborted: boolean;
}

export interface NeuralTtsBackend {
	resolvePack(language?: string): VoicePackSpec | undefined;
	synthesize(
		pack: VoicePackSpec,
		text: string,
		language: string | undefined,
		shouldContinue: () => boolean,
	): Promise<NeuralTtsResult | null>;
}

interface SherpaGeneratedAudio {
	samples: Float32Array;
	sampleRate: number;
}

interface SherpaOfflineTts {
	readonly sampleRate: number;
	generateAsync(obj: {
		text: string;
		generationConfig?: Record<string, unknown>;
		enableExternalBuffer?: boolean;
		onProgress?: (info: { samples: Float32Array; progress: number }) => number | boolean | void;
	}): Promise<SherpaGeneratedAudio>;
}

interface SherpaOnnxModule {
	OfflineTts: {
		createAsync(config: Record<string, unknown>): Promise<SherpaOfflineTts>;
	};
	GenerationConfig: new (opts?: Record<string, unknown>) => Record<string, unknown>;
}

let cachedAddon: SherpaOnnxModule | null | undefined;

function loadSherpaOnnx(): SherpaOnnxModule | null {
	if (cachedAddon !== undefined) return cachedAddon;
	try {
		const req = typeof require === "function" ? require : createRequire(import.meta.url);
		const mod = req("sherpa-onnx-node") as SherpaOnnxModule;
		if (!mod?.OfflineTts?.createAsync || !mod?.GenerationConfig) {
			console.warn("[pine:neural-tts] sherpa-onnx-node loaded but missing OfflineTts.createAsync / GenerationConfig");
			cachedAddon = null;
			return null;
		}
		cachedAddon = mod;
		return mod;
	} catch (err) {
		console.warn("[pine:neural-tts] sherpa-onnx-node unavailable:", err instanceof Error ? err.message : String(err));
		cachedAddon = null;
		return null;
	}
}

function defaultSystemLanguage(): string {
	const raw = Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG || "en";
	return raw.toLowerCase().split(/[-_.]/)[0] || "en";
}

function resolveBaseLang(pack: VoicePackSpec, language?: string): string {
	const raw = language?.trim() || defaultSystemLanguage();
	const base = raw.toLowerCase().split(/[-_.]/)[0];
	if (pack.languages.includes(base)) return base;
	return pack.languages[0] ?? "en";
}

export class DesktopNeuralTts implements NeuralTtsBackend {
	private readonly models: VoiceModelManager;
	private loadedPackId?: string;
	private engine?: SherpaOfflineTts;
	private lock: Promise<void> = Promise.resolve();

	constructor(models: VoiceModelManager) {
		this.models = models;
	}

	isAvailable(): boolean {
		return loadSherpaOnnx() !== null;
	}

	/**
	 * Resolve which installed neural voice pack should speak `language`, or `undefined` to use
	 * the operating system's built-in TTS.
	 */
	resolvePack(language?: string): VoicePackSpec | undefined {
		if (!this.isAvailable()) return undefined;
		const activeId = this.models.activeId();
		if (activeId === SYSTEM_VOICE_ID) return undefined;
		const active = this.models.findPack(activeId);
		if (active && this.models.installedDir(active.id) && packSupportsLanguage(active, language)) {
			return active;
		}
		// If the active pack is single-language and doesn't cover this reply's language, see if
		// another installed pack does before falling back to system TTS.
		if (language && language.trim()) {
			const fallback = this.models.installedPacks().find((p) => packSupportsLanguage(p, language));
			if (fallback) return fallback;
		}
		return undefined;
	}

	/**
	 * Synthesise `text` into mono Float32 PCM using `pack`. Returns `null` on failure so the caller
	 * can seamlessly fall back to system TTS.
	 */
	synthesize(
		pack: VoicePackSpec,
		text: string,
		language: string | undefined,
		shouldContinue: () => boolean,
	): Promise<NeuralTtsResult | null> {
		return this.serialized(async () => {
			try {
				if (!shouldContinue()) {
					return { samples: new Float32Array(0), sampleRate: 0, packId: pack.id, synthMs: 0, aborted: true };
				}
				const startedAt = Date.now();
				const dir = this.models.installedDir(pack.id);
				if (!dir) return null;
				const sherpa = loadSherpaOnnx();
				if (!sherpa) return null;
				const tts = await this.ensureLoaded(sherpa, pack, dir);
				if (!tts) return null;
				if (!shouldContinue()) {
					return { samples: new Float32Array(0), sampleRate: tts.sampleRate, packId: pack.id, synthMs: 0, aborted: true };
				}

				const { inputText, generationConfig, empty } = this.buildRequest(sherpa, pack, text, language);
				if (empty) return null;

				let aborted = false;
				let audio: SherpaGeneratedAudio;
				try {
					// Electron enables the V8 Memory Cage which rejects napi_create_external_arraybuffer
					// ("External buffers are not allowed"). Always copy into a V8-owned buffer.
					audio = await tts.generateAsync({
						text: inputText,
						generationConfig,
						enableExternalBuffer: false,
						onProgress: () => {
							if (shouldContinue()) return 1;
							aborted = true;
							return 0;
						},
					});
				} catch (err) {
					console.warn(`[pine:neural-tts] synthesis failed for ${pack.id}:`, err);
					return null;
				}

				const synthMs = Date.now() - startedAt;
				if (aborted || !shouldContinue()) {
					return {
						samples: new Float32Array(0),
						sampleRate: audio?.sampleRate || tts.sampleRate,
						packId: pack.id,
						synthMs,
						aborted: true,
					};
				}
				if (!audio?.samples?.length || !audio.sampleRate || audio.sampleRate <= 0) return null;
				return {
					samples: audio.samples,
					sampleRate: audio.sampleRate,
					packId: pack.id,
					synthMs,
					aborted: false,
				};
			} catch (err) {
				console.warn(`[pine:neural-tts] unexpected error for ${pack.id}:`, err);
				return null;
			}
		});
	}

	/** Release the currently loaded native model (or only `packId` when specified). */
	unload(packId?: string): Promise<void> {
		return this.serialized(async () => {
			if (packId !== undefined && this.loadedPackId !== packId) return;
			this.engine = undefined;
			this.loadedPackId = undefined;
		});
	}

	private serialized<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.lock.then(fn, fn);
		this.lock = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async ensureLoaded(
		sherpa: SherpaOnnxModule,
		pack: VoicePackSpec,
		dir: string,
	): Promise<SherpaOfflineTts | null> {
		if (this.loadedPackId === pack.id && this.engine) return this.engine;
		this.engine = undefined;
		this.loadedPackId = undefined;

		const numThreads = Math.max(2, Math.min(4, os.cpus().length || 2));
		const modelConfig =
			pack.engine === "supertonic"
				? {
						supertonic: {
							durationPredictor: path.join(dir, "duration_predictor.int8.onnx"),
							textEncoder: path.join(dir, "text_encoder.int8.onnx"),
							vectorEstimator: path.join(dir, "vector_estimator.int8.onnx"),
							vocoder: path.join(dir, "vocoder.int8.onnx"),
							ttsJson: path.join(dir, "tts.json"),
							unicodeIndexer: path.join(dir, "unicode_indexer.bin"),
							voiceStyle: path.join(dir, "voice.bin"),
						},
						numThreads,
						debug: 0,
						provider: "cpu",
					}
				: {
						vits: {
							model: path.join(dir, pack.modelFile ?? ""),
							lexicon: pack.lexiconFile ? path.join(dir, pack.lexiconFile) : "",
							tokens: path.join(dir, "tokens.txt"),
						},
						numThreads,
						debug: 0,
						provider: "cpu",
					};
		const config = {
			model: modelConfig,
			maxNumSentences: 1,
			silenceScale: 0.2,
		};

		try {
			const created = await sherpa.OfflineTts.createAsync(config);
			this.engine = created;
			this.loadedPackId = pack.id;
			return created;
		} catch (err) {
			console.warn(`[pine:neural-tts] failed to load ${pack.id}:`, err);
			return null;
		}
	}

	private buildRequest(
		sherpa: SherpaOnnxModule,
		pack: VoicePackSpec,
		text: string,
		language?: string,
	): { inputText: string; generationConfig: Record<string, unknown>; empty: boolean } {
		if (pack.engine === "supertonic") {
			const baseLang = resolveBaseLang(pack, language);
			return {
				inputText: text,
				generationConfig: new sherpa.GenerationConfig({
					sid: pack.speakerId,
					speed: pack.speed,
					numSteps: pack.numSteps,
					silenceScale: 0.2,
					extra: { lang: baseLang },
				}),
				empty: false,
			};
		}
		if (!pack.lexiconFile) {
			const phonemeCodepoints = frenchToCodepoints(text);
			return {
				inputText: "",
				generationConfig: new sherpa.GenerationConfig({
					sid: pack.speakerId,
					speed: pack.speed,
					silenceScale: 0.2,
					phonemeCodepoints,
				}),
				empty: phonemeCodepoints.length === 0,
			};
		}
		const normalized = normalizeEnglishForLexicon(text);
		return {
			inputText: normalized,
			generationConfig: new sherpa.GenerationConfig({
				sid: pack.speakerId,
				speed: pack.speed,
				silenceScale: 0.2,
			}),
			empty: normalized.length === 0,
		};
	}
}
