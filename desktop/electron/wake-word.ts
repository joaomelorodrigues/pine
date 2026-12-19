// On-device wake-word spotter ("Hey Pine" / "Pine") for the desktop app, backed by
// sherpa-onnx-node's KeywordSpotter and native 16 kHz mono PCM16LE capture.
//
// - Opt-in (disabled by default); zero weights are shipped in the Electron bundle.
// - Model archive downloads on demand from a pinned HTTPS URL with SHA-256 verification and
//   safe in-process .tar.bz2 extraction into <userData>/voices/wake-word/.
// - Runs strictly in the Electron main process (Rule 10): the renderer never gets getUserMedia.
// - Automatically pauses whenever dictation is active, Read Aloud is speaking, no Pine window
//   is visible, or the computer is sleeping/locked, and stops capture before handing off the
//   microphone to dictation on a trigger.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type {
	WakeWordModelStatus,
	WakeWordPauseReason,
	WakeWordPhrase,
	WakeWordRuntimeState,
	WakeWordState,
	WakeWordTriggerEvent,
} from "../src/bridge.ts";
import { extractTarBz2SafelyInProcess } from "./tar-bz2.ts";

export type { WakeWordModelStatus, WakeWordPauseReason, WakeWordPhrase, WakeWordRuntimeState, WakeWordState, WakeWordTriggerEvent };

export const WAKE_WORD_PHRASES: readonly WakeWordPhrase[] = ["hey-pine", "pine"];

export const WAKE_WORD_MODEL = {
	id: "kws-zh-en-3m-2025-12-20",
	name: "Zipformer KWS 3M",
	url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2",
	sha256: "68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6",
	sizeBytes: 32_885_699,
	license: "Apache-2.0",
	encoder: "encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx",
	decoder: "decoder-epoch-13-avg-2-chunk-16-left-64.onnx",
	joiner: "joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx",
	tokens: "tokens.txt",
	requiredFiles: [
		"encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx",
		"decoder-epoch-13-avg-2-chunk-16-left-64.onnx",
		"joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx",
		"tokens.txt",
	] as readonly string[],
} as const;

const SAMPLE_RATE = 16_000;
const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 80 * 1024 * 1024;
const COOLDOWN_MS = 2_000;
// Recreate the sherpa-onnx OnlineStream during quiet pauses so long-running sessions keep
// bounded native feature buffers and fresh Zipformer encoder context (reset() alone only
// clears decoder hypotheses, which degrades recall after ~20-30 s of continuous audio).
// Wait >= 2.5 s of silence so Zipformer chunk-16 trailing context finishes decoding first.
const SILENCE_RESET_SAMPLES = Math.round(SAMPLE_RATE * 2.5);
const MIN_STREAM_SAMPLES_BEFORE_RESET = SAMPLE_RATE * 10;
const HARD_STREAM_RESET_SAMPLES = SAMPLE_RATE * 120;
const MIN_SILENCE_RMS = 0.005;
const MAX_NOISE_FLOOR = 0.03;
const RESUME_GRACE_MS: Record<WakeWordPauseReason, number> = {
	dictating: 350,
	speaking: 450,
	hidden: 150,
	sleep: 600,
};
const PAUSE_PRIORITY: readonly WakeWordPauseReason[] = ["sleep", "dictating", "speaking", "hidden"];
const READY_MARKER = ".ready";
const CONFIG_FILE = "config.json";
const MODEL_DIRNAME = "model";
const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

/** Validate a persisted or IPC phrase value, defaulting to `"hey-pine"`. */
export function normalizeWakePhrase(raw: unknown): WakeWordPhrase {
	return raw === "pine" ? "pine" : "hey-pine";
}

/**
 * Phoneme keyword rules (CMU ARPAbet) for `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`.
 * `"hey-pine"` includes H-dropped (`EY1`) and French open-E (`EH1`) variants alongside `HH EY1`,
 * tuned over live room acoustics for high recall with zero false positives on similar words
 * (`fine`, `line`, `mine`, `nine`, `pain`, `time`).
 */
export function keywordRulesForPhrase(phrase: WakeWordPhrase): string {
	if (phrase === "pine") {
		return [
			"P AY1 N :1.5 #0.06 @PINE",
			"HH EY1 P AY1 N :2.5 #0.10 @PINE",
		].join("\n") + "\n";
	}
	return [
		"HH EY1 P AY1 N :2.5 #0.10 @HEY_PINE",
		"EY1 P AY1 N :2.2 #0.14 @HEY_PINE",
		"EH1 P AY1 N :2.2 #0.14 @HEY_PINE",
	].join("\n") + "\n";
}

/** Convert signed 16-bit little-endian PCM bytes into normalized `[-1, 1]` Float32 samples. */
export function pcm16LeToFloat32(bytes: Buffer): Float32Array {
	const count = bytes.length >> 1;
	const out = new Float32Array(count);
	for (let i = 0; i < count; i++) {
		out[i] = bytes.readInt16LE(i * 2) / 32768;
	}
	return out;
}

interface SherpaOnlineStream {
	acceptWaveform(obj: { sampleRate: number; samples: Float32Array }): void;
}

interface SherpaKeywordSpotter {
	createStream(): SherpaOnlineStream;
	isReady(stream: SherpaOnlineStream): boolean;
	decode(stream: SherpaOnlineStream): void;
	reset(stream: SherpaOnlineStream): void;
	getResult(stream: SherpaOnlineStream): { keyword?: string } | null;
}

interface SherpaKwsModule {
	KeywordSpotter: new (config: Record<string, unknown>) => SherpaKeywordSpotter;
}

let cachedAddon: SherpaKwsModule | null | undefined;

function loadSherpaKws(): SherpaKwsModule | null {
	if (cachedAddon !== undefined) return cachedAddon;
	try {
		const req = typeof require === "function" ? require : createRequire(import.meta.url);
		const mod = req("sherpa-onnx-node") as SherpaKwsModule;
		if (typeof mod?.KeywordSpotter !== "function") {
			cachedAddon = null;
			return null;
		}
		cachedAddon = mod;
		return mod;
	} catch {
		cachedAddon = null;
		return null;
	}
}

function directorySize(dir: string): number {
	let sum = 0;
	const stack = [dir];
	while (stack.length > 0) {
		const cur = stack.pop()!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(cur, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const e of entries) {
			const full = path.join(cur, e.name);
			if (e.isDirectory()) stack.push(full);
			else if (e.isFile()) {
				try {
					sum += fs.statSync(full).size;
				} catch {
					// file vanished mid-scan
				}
			}
		}
	}
	return sum;
}

class CancelledError extends Error {
	constructor() {
		super("cancelled");
	}
}

interface PersistedConfig {
	enabled: boolean;
	phrase: WakeWordPhrase;
}

export interface WakeWordOptions {
	/** Resolve the OS command that streams raw 16 kHz mono Int16LE PCM to stdout. */
	resolvePcmCommand: () => Promise<string[]>;
	/** Called whenever WakeWordState changes. */
	onState?: (state: WakeWordState) => void;
	/** Called when the wake word is detected; capture is already stopped before this fires. */
	onTriggered?: (event: WakeWordTriggerEvent) => void;
	/** Injectable fetch for tests. */
	fetchImpl?: typeof fetch;
	/** Injectable platform check (defaults to `darwin` and `linux` with `sherpa-onnx-node`). */
	supported?: boolean;
	/** Injectable spotter factory for tests. */
	createSpotter?: (modelDir: string, phrase: WakeWordPhrase) => SherpaKeywordSpotter;
}

export class WakeWordManager {
	private readonly root: string;
	private readonly modelDir: string;
	private readonly configFile: string;
	private readonly resolvePcmCommand: () => Promise<string[]>;
	private readonly onState?: (state: WakeWordState) => void;
	private readonly onTriggered?: (event: WakeWordTriggerEvent) => void;
	private readonly fetchImpl: typeof fetch;
	private readonly supported: boolean;
	private readonly createSpotterFn: (modelDir: string, phrase: WakeWordPhrase) => SherpaKeywordSpotter;

	private enabled = false;
	private phrase: WakeWordPhrase = "hey-pine";
	private downloading = false;
	private progress = 0;
	private downloadError?: string;
	private runtimeError?: string;
	private downloadJob?: { cancelled: boolean; controller?: AbortController };

	private pauseReasons = new Set<WakeWordPauseReason>();
	private resumeTimer?: ReturnType<typeof setTimeout>;
	private restartTimer?: ReturnType<typeof setTimeout>;
	private consecutiveRestarts = 0;
	private lastTriggerAt = 0;
	private disposed = false;

	private spotter?: SherpaKeywordSpotter;
	private spotterPhrase?: WakeWordPhrase;
	private stream?: SherpaOnlineStream;
	private child?: ChildProcess;
	private captureState: "idle" | "starting" | "listening" = "idle";
	private captureGen = 0;
	private oddByte?: number;
	private streamSamples = 0;
	private silentSamples = 0;
	private noiseFloor = MIN_SILENCE_RMS;

	constructor(root: string, options: WakeWordOptions) {
		this.root = path.resolve(root);
		this.modelDir = path.join(this.root, MODEL_DIRNAME);
		this.configFile = path.join(this.root, CONFIG_FILE);
		this.resolvePcmCommand = options.resolvePcmCommand;
		this.onState = options.onState;
		this.onTriggered = options.onTriggered;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.createSpotterFn = options.createSpotter ?? ((dir, phrase) => this.buildSpotter(dir, phrase));
		this.supported =
			options.supported ??
			((process.platform === "darwin" || process.platform === "linux") && loadSherpaKws() !== null);

		this.pruneStaleStaging();
		this.loadConfig();
	}

	/** Current snapshot safe to send to the renderer. */
	status(): WakeWordState {
		const installed = this.isInstalled();
		const modelStatus: WakeWordModelStatus = this.downloading
			? "downloading"
			: installed
				? "installed"
				: this.downloadError
					? "error"
					: "not_installed";
		const installedBytes = installed ? directorySize(this.modelDir) : 0;
		const pauseReason = this.activePauseReason();
		const error = this.downloadError ?? this.runtimeError;

		let state: WakeWordRuntimeState;
		if (!this.supported || !this.enabled) state = "off";
		else if (this.downloading) state = "downloading";
		else if (!installed) state = error ? "error" : "off";
		else if (error) state = "error";
		else if (pauseReason) state = "paused";
		else if (this.captureState === "listening") state = "listening";
		else if (this.captureState === "starting") state = "starting";
		else state = "starting";

		return {
			supported: this.supported,
			enabled: this.supported && this.enabled,
			phrase: this.phrase,
			modelStatus,
			...(this.downloading ? { progress: this.progress } : {}),
			modelSizeBytes: WAKE_WORD_MODEL.sizeBytes,
			installedBytes,
			license: WAKE_WORD_MODEL.license,
			state,
			...(state === "paused" && pauseReason ? { pauseReason } : {}),
			...(error ? { error } : {}),
		};
	}

	/** Start listening at boot if previously enabled and installed. */
	startIfEnabled(): void {
		if (!this.supported || !this.enabled || this.disposed) return;
		if (!this.isInstalled()) {
			// If the model was removed externally while enabled, turn off cleanly rather than downloading silently on boot.
			this.enabled = false;
			this.saveConfig();
			this.emit();
			return;
		}
		this.syncCapture();
	}

	/** Enable or disable wake-word listening. Enabling automatically downloads the KWS model if missing. */
	async setEnabled(enabled: boolean): Promise<WakeWordState> {
		if (!this.supported) return this.status();
		if (enabled) {
			this.enabled = true;
			this.runtimeError = undefined;
			this.downloadError = undefined;
			this.consecutiveRestarts = 0;
			this.saveConfig();
			if (!this.isInstalled()) {
				this.startDownload();
			} else {
				this.syncCapture();
			}
		} else {
			this.enabled = false;
			this.runtimeError = undefined;
			this.saveConfig();
			this.cancelDownloadInternal();
			this.stopCapture();
			this.releaseSpotter();
			this.emit();
		}
		return this.status();
	}

	/** Switch between `"hey-pine"` and `"pine"`. Restarts the spotter immediately if listening. */
	async setPhrase(raw: unknown): Promise<WakeWordState> {
		const next = normalizeWakePhrase(raw);
		if (next === this.phrase) return this.status();
		this.phrase = next;
		this.runtimeError = undefined;
		this.saveConfig();
		this.releaseSpotter();
		if (this.enabled && this.isInstalled() && !this.activePauseReason()) {
			this.stopCapture();
			this.syncCapture();
		} else {
			this.emit();
		}
		return this.status();
	}

	/** Cancel an in-progress KWS model download and turn wake word off. */
	cancelDownload(): WakeWordState {
		this.cancelDownloadInternal();
		if (!this.isInstalled()) {
			this.enabled = false;
			this.saveConfig();
		}
		this.emit();
		return this.status();
	}

	/** Remove the installed KWS model from disk (also disables wake word). */
	deleteModel(): WakeWordState {
		this.enabled = false;
		this.runtimeError = undefined;
		this.downloadError = undefined;
		this.saveConfig();
		this.cancelDownloadInternal();
		this.stopCapture();
		this.releaseSpotter();
		try {
			fs.rmSync(this.modelDir, RM_OPTS);
		} catch {
			// ignore
		}
		this.emit();
		return this.status();
	}

	/**
	 * Pause or release a named reason (`"dictating"`, `"speaking"`, `"hidden"`, `"sleep"`).
	 * Multiple reasons compose cleanly; capture resumes only when all reasons clear.
	 */
	setPaused(reason: WakeWordPauseReason, paused: boolean): void {
		if (this.disposed) return;
		const had = this.pauseReasons.has(reason);
		if (paused) {
			if (had) return;
			this.pauseReasons.add(reason);
			this.clearTimers();
			this.stopCapture();
			this.emit();
		} else {
			if (!had) return;
			this.pauseReasons.delete(reason);
			if (this.pauseReasons.size > 0 || !this.enabled || !this.isInstalled() || this.downloading) {
				this.emit();
				return;
			}
			this.clearResumeTimer();
			const grace = RESUME_GRACE_MS[reason] ?? 200;
			this.resumeTimer = setTimeout(() => {
				this.resumeTimer = undefined;
				this.syncCapture();
			}, grace);
			this.resumeTimer.unref?.();
			this.emit();
		}
	}

	/** Stop capture, cancel downloads, and release resources on app quit. */
	dispose(): void {
		this.disposed = true;
		this.clearTimers();
		this.cancelDownloadInternal();
		this.stopCapture();
		this.releaseSpotter();
	}

	isInstalled(): boolean {
		if (!fs.existsSync(path.join(this.modelDir, READY_MARKER))) return false;
		return WAKE_WORD_MODEL.requiredFiles.every((f) => fs.existsSync(path.join(this.modelDir, f)));
	}

	private activePauseReason(): WakeWordPauseReason | undefined {
		for (const r of PAUSE_PRIORITY) {
			if (this.pauseReasons.has(r)) return r;
		}
		return undefined;
	}

	private emit(): void {
		if (this.disposed) return;
		this.onState?.(this.status());
	}

	private loadConfig(): void {
		try {
			const raw = JSON.parse(fs.readFileSync(this.configFile, "utf8")) as Partial<PersistedConfig>;
			this.enabled = raw.enabled === true;
			this.phrase = normalizeWakePhrase(raw.phrase);
		} catch {
			this.enabled = false;
			this.phrase = "hey-pine";
		}
	}

	private saveConfig(): void {
		try {
			fs.mkdirSync(this.root, { recursive: true });
			const tmp = `${this.configFile}.${process.pid}.tmp`;
			const data: PersistedConfig = { enabled: this.enabled, phrase: this.phrase };
			fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
			fs.renameSync(tmp, this.configFile);
		} catch {
			// best effort
		}
	}

	private pruneStaleStaging(): void {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(this.root, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (e.name.startsWith(".staging-")) {
				try {
					fs.rmSync(path.join(this.root, e.name), RM_OPTS);
				} catch {
					// ignore
				}
			}
		}
	}

	private startDownload(): void {
		if (this.downloading) return;
		const job: { cancelled: boolean; controller?: AbortController } = { cancelled: false };
		this.downloadJob = job;
		this.downloading = true;
		this.progress = 0;
		this.downloadError = undefined;
		this.emit();

		void this.runDownload(job).catch(() => {});
	}

	private cancelDownloadInternal(): void {
		if (!this.downloadJob) return;
		this.downloadJob.cancelled = true;
		try {
			this.downloadJob.controller?.abort();
		} catch {
			// ignore
		}
		this.downloadJob = undefined;
		this.downloading = false;
		this.progress = 0;
	}

	private async runDownload(job: { cancelled: boolean; controller?: AbortController }): Promise<void> {
		const stagingDir = path.join(this.root, `.staging-${randomUUID()}`);
		const partFile = path.join(stagingDir, "download.part");
		const unpackDir = path.join(stagingDir, "unpacked");
		try {
			fs.mkdirSync(stagingDir, { recursive: true });
			const controller = new AbortController();
			job.controller = controller;

			const res = await this.fetchImpl(WAKE_WORD_MODEL.url, {
				redirect: "follow",
				signal: controller.signal,
				headers: { "User-Agent": "pine-desktop" },
			});
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`Download failed (HTTP ${res.status}).`);
			}
			const contentLength = Number(res.headers.get("content-length") ?? "0");
			const total = contentLength > 0 ? contentLength : WAKE_WORD_MODEL.sizeBytes;
			if (contentLength > MAX_DOWNLOAD_BYTES) {
				await res.body?.cancel().catch(() => {});
				throw new Error("Wake-word archive exceeds size limit.");
			}
			if (!res.body) throw new Error("Empty download response.");

			const hasher = createHash("sha256");
			const ws = fs.createWriteStream(partFile, { mode: 0o600 });
			let downloaded = 0;
			let lastEmit = 0;

			const reader = res.body.getReader();
			try {
				while (true) {
					if (job.cancelled || this.disposed) throw new CancelledError();
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.byteLength === 0) continue;
					downloaded += value.byteLength;
					if (downloaded > MAX_DOWNLOAD_BYTES) throw new Error("Wake-word archive exceeds size limit.");
					hasher.update(value);
					if (!ws.write(value)) {
						await new Promise<void>((resolve, reject) => {
							const onDrain = () => {
								ws.off("error", onError);
								resolve();
							};
							const onError = (err: Error) => {
								ws.off("drain", onDrain);
								reject(err);
							};
							ws.once("drain", onDrain);
							ws.once("error", onError);
						});
					}
					const pct = Math.min(0.85, (downloaded / Math.max(1, total)) * 0.85);
					const now = Date.now();
					if (now - lastEmit >= 120 || pct - this.progress >= 0.02) {
						this.progress = pct;
						lastEmit = now;
						this.emit();
					}
				}
			} finally {
				await new Promise<void>((resolve) => ws.end(() => resolve()));
			}

			if (job.cancelled || this.disposed) throw new CancelledError();
			const digest = hasher.digest("hex");
			if (digest !== WAKE_WORD_MODEL.sha256) {
				throw new Error("Wake-word model checksum mismatch; download rejected.");
			}

			this.progress = 0.88;
			this.emit();
			fs.mkdirSync(unpackDir, { recursive: true });
			await extractTarBz2SafelyInProcess(partFile, {
				destDir: unpackDir,
				allowedFiles: WAKE_WORD_MODEL.requiredFiles,
				maxUnpackedBytes: MAX_UNPACKED_BYTES,
				shouldCancel: () => job.cancelled || this.disposed,
			});
			if (job.cancelled || this.disposed) throw new CancelledError();

			for (const req of WAKE_WORD_MODEL.requiredFiles) {
				if (!fs.existsSync(path.join(unpackDir, req))) {
					throw new Error(`Wake-word archive is missing ${req}.`);
				}
			}
			fs.writeFileSync(path.join(unpackDir, READY_MARKER), `${WAKE_WORD_MODEL.id}\n`, { mode: 0o600 });

			fs.rmSync(this.modelDir, RM_OPTS);
			fs.renameSync(unpackDir, this.modelDir);

			this.downloading = false;
			this.downloadJob = undefined;
			this.progress = 1;
			this.downloadError = undefined;
			this.emit();
			if (this.enabled && !this.disposed) {
				this.syncCapture();
			}
		} catch (err) {
			this.downloading = false;
			this.downloadJob = undefined;
			this.progress = 0;
			if (!(err instanceof CancelledError) && !job.cancelled && !this.disposed) {
				this.downloadError = err instanceof Error ? err.message : String(err);
				this.enabled = false;
				this.saveConfig();
			}
			this.emit();
		} finally {
			try {
				fs.rmSync(stagingDir, RM_OPTS);
			} catch {
				// ignore
			}
		}
	}

	private buildSpotter(modelDir: string, phrase: WakeWordPhrase): SherpaKeywordSpotter {
		const mod = loadSherpaKws();
		if (!mod) throw new Error("On-device wake-word engine (sherpa-onnx-node) is unavailable on this platform.");
		const keywordsFile = path.join(modelDir, `pine-keywords-${phrase}.txt`);
		fs.writeFileSync(keywordsFile, keywordRulesForPhrase(phrase), { encoding: "utf8", mode: 0o600 });
		return new mod.KeywordSpotter({
			featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
			modelConfig: {
				transducer: {
					encoder: path.join(modelDir, WAKE_WORD_MODEL.encoder),
					decoder: path.join(modelDir, WAKE_WORD_MODEL.decoder),
					joiner: path.join(modelDir, WAKE_WORD_MODEL.joiner),
				},
				tokens: path.join(modelDir, WAKE_WORD_MODEL.tokens),
				numThreads: Math.min(2, Math.max(1, os.cpus().length)),
				provider: "cpu",
				debug: 0,
			},
			maxActivePaths: 4,
			numTrailingBlanks: 1,
			keywordsScore: 1.5,
			keywordsThreshold: 0.25,
			keywordsFile,
		});
	}

	private ensureSpotter(): SherpaKeywordSpotter {
		if (this.spotter && this.spotterPhrase === this.phrase) return this.spotter;
		this.releaseSpotter();
		this.spotter = this.createSpotterFn(this.modelDir, this.phrase);
		this.spotterPhrase = this.phrase;
		return this.spotter;
	}

	private releaseSpotter(): void {
		this.stream = undefined;
		this.spotter = undefined;
		this.spotterPhrase = undefined;
	}

	private syncCapture(): void {
		if (this.disposed || !this.supported || !this.enabled || !this.isInstalled() || this.downloading) {
			this.stopCapture();
			this.emit();
			return;
		}
		if (this.activePauseReason()) {
			this.stopCapture();
			this.emit();
			return;
		}
		if (this.child || this.captureState === "starting") return;
		void this.startCapture();
	}

	private async startCapture(): Promise<void> {
		const gen = ++this.captureGen;
		this.captureState = "starting";
		this.runtimeError = undefined;
		this.oddByte = undefined;
		this.emit();

		let command: string[];
		let spotter: SherpaKeywordSpotter;
		try {
			command = await this.resolvePcmCommand();
			if (this.disposed || gen !== this.captureGen || !this.enabled || this.activePauseReason()) return;
			spotter = this.ensureSpotter();
		} catch (err) {
			if (gen !== this.captureGen) return;
			this.captureState = "idle";
			this.runtimeError = err instanceof Error ? err.message : String(err);
			this.enabled = false;
			this.saveConfig();
			this.emit();
			return;
		}

		if (this.disposed || gen !== this.captureGen || !this.enabled || this.activePauseReason()) {
			this.captureState = "idle";
			this.emit();
			return;
		}

		const stream = spotter.createStream();
		this.stream = stream;
		this.streamSamples = 0;
		this.silentSamples = 0;
		this.noiseFloor = MIN_SILENCE_RMS;

		let child: ChildProcess;
		try {
			child = spawn(command[0], command.slice(1), {
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (err) {
			this.captureState = "idle";
			this.runtimeError = err instanceof Error ? err.message : String(err);
			this.enabled = false;
			this.saveConfig();
			this.emit();
			return;
		}
		this.child = child;
		child.stdin?.on("error", () => {});

		let stderrBuf = "";
		let reportedCode: string | undefined;
		let reportedError: string | undefined;

		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			if (gen !== this.captureGen) return;
			stderrBuf += chunk;
			let nl = stderrBuf.indexOf("\n");
			while (nl >= 0) {
				const line = stderrBuf.slice(0, nl).trim();
				stderrBuf = stderrBuf.slice(nl + 1);
				if (line.startsWith("{")) {
					try {
						const msg = JSON.parse(line) as { type?: string; code?: string; message?: string };
						if (msg.type === "ready" && this.captureState === "starting") {
							this.captureState = "listening";
							this.consecutiveRestarts = 0;
							this.emit();
						} else if (msg.type === "error") {
							reportedCode = msg.code;
							reportedError = msg.message;
						}
					} catch {
						// ignore non-JSON stderr lines
					}
				} else if (line && !reportedError) {
					reportedError = line;
				}
				nl = stderrBuf.indexOf("\n");
			}
		});

		child.stdout?.on("data", (chunk: Buffer) => {
			if (gen !== this.captureGen || !this.spotter || !this.stream) return;
			if (this.captureState === "starting") {
				this.captureState = "listening";
				this.consecutiveRestarts = 0;
				this.emit();
			}
			this.processPcmChunk(chunk);
		});

		child.once("error", (err) => {
			if (gen !== this.captureGen) return;
			this.cleanupChild(child);
			this.runtimeError = err.message;
			this.enabled = false;
			this.saveConfig();
			this.emit();
		});

		child.once("exit", (code) => {
			if (gen !== this.captureGen) return;
			this.cleanupChild(child);
			if (!this.enabled || this.disposed || this.activePauseReason()) {
				this.emit();
				return;
			}
			if (reportedCode === "device_changed" && this.consecutiveRestarts < 4) {
				this.consecutiveRestarts += 1;
				this.restartTimer = setTimeout(() => {
					this.restartTimer = undefined;
					this.syncCapture();
				}, 500 * this.consecutiveRestarts);
				this.restartTimer.unref?.();
				this.emit();
				return;
			}
			if (code !== 0 || reportedError) {
				this.runtimeError = reportedError || `Microphone capture exited with code ${code ?? "unknown"}.`;
				this.enabled = false;
				this.saveConfig();
			}
			this.emit();
		});
	}

	private processPcmChunk(raw: Buffer): void {
		if (!this.spotter || !this.stream || raw.length === 0) return;
		let buf = raw;
		if (this.oddByte !== undefined) {
			buf = Buffer.concat([Buffer.from([this.oddByte]), raw]);
			this.oddByte = undefined;
		}
		if (buf.length % 2 === 1) {
			this.oddByte = buf[buf.length - 1];
			buf = buf.subarray(0, buf.length - 1);
		}
		if (buf.length === 0) return;

		const samples = pcm16LeToFloat32(buf);
		try {
			this.maybeRefreshStream(samples);
			this.stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
			this.streamSamples += samples.length;
			while (this.spotter.isReady(this.stream)) {
				this.spotter.decode(this.stream);
				const result = this.spotter.getResult(this.stream);
				const keyword = result?.keyword?.trim();
				if (keyword) {
					this.spotter.reset(this.stream);
					const now = Date.now();
					if (now - this.lastTriggerAt < COOLDOWN_MS) {
						this.stream = this.spotter.createStream();
						this.streamSamples = 0;
						this.silentSamples = 0;
						continue;
					}
					this.lastTriggerAt = now;
					const phrase = this.phrase;
					// Stop capture immediately so the microphone is free before dictation starts.
					this.stopCapture();
					// If dictation does not start within the cooldown window, resume listening cleanly.
					this.clearResumeTimer();
					this.resumeTimer = setTimeout(() => {
						this.resumeTimer = undefined;
						this.syncCapture();
					}, COOLDOWN_MS);
					this.resumeTimer.unref?.();
					this.emit();
					this.onTriggered?.({ phrase, keyword, at: now });
					return;
				}
			}
		} catch (err) {
			this.stopCapture();
			this.runtimeError = err instanceof Error ? err.message : String(err);
			this.enabled = false;
			this.saveConfig();
			this.emit();
		}
	}

	private maybeRefreshStream(samples: Float32Array): void {
		if (!this.spotter || !this.stream || samples.length === 0) return;
		let sumSq = 0;
		for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
		const rms = Math.sqrt(sumSq / samples.length);
		const silenceThreshold = Math.max(MIN_SILENCE_RMS, this.noiseFloor * 2.2);
		if (rms < silenceThreshold) {
			this.noiseFloor = Math.max(0.001, this.noiseFloor * 0.92 + rms * 0.08);
			this.silentSamples += samples.length;
			if (this.streamSamples >= MIN_STREAM_SAMPLES_BEFORE_RESET && this.silentSamples >= SILENCE_RESET_SAMPLES) {
				this.stream = this.spotter.createStream();
				this.streamSamples = 0;
				this.silentSamples = 0;
			}
		} else {
			this.silentSamples = 0;
			this.noiseFloor = Math.min(MAX_NOISE_FLOOR, this.noiseFloor * 0.998 + rms * 0.002);
			if (this.streamSamples >= HARD_STREAM_RESET_SAMPLES) {
				this.stream = this.spotter.createStream();
				this.streamSamples = 0;
			}
		}
	}

	private cleanupChild(child: ChildProcess): void {
		if (this.child === child) this.child = undefined;
		this.stream = undefined;
		this.oddByte = undefined;
		this.streamSamples = 0;
		this.silentSamples = 0;
		this.captureState = "idle";
	}

	private stopCapture(): void {
		this.captureGen += 1;
		this.clearRestartTimer();
		const child = this.child;
		this.child = undefined;
		this.stream = undefined;
		this.oddByte = undefined;
		this.streamSamples = 0;
		this.silentSamples = 0;
		this.captureState = "idle";
		if (!child) return;
		try {
			child.stdout?.removeAllListeners("data");
			child.stderr?.removeAllListeners("data");
			child.stdin?.end();
		} catch {
			// ignore
		}
		const killer = setTimeout(() => {
			if (child.exitCode === null && !child.killed) {
				try {
					child.kill("SIGTERM");
				} catch {
					// ignore
				}
			}
		}, 400);
		killer.unref?.();
		const hardKiller = setTimeout(() => {
			if (child.exitCode === null && !child.killed) {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
		}, 1500);
		hardKiller.unref?.();
		child.once("exit", () => {
			clearTimeout(killer);
			clearTimeout(hardKiller);
		});
	}

	private clearResumeTimer(): void {
		if (this.resumeTimer) {
			clearTimeout(this.resumeTimer);
			this.resumeTimer = undefined;
		}
	}

	private clearRestartTimer(): void {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = undefined;
		}
	}

	private clearTimers(): void {
		this.clearResumeTimer();
		this.clearRestartTimer();
	}
}
