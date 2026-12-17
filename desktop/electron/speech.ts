// On-device text-to-speech for the desktop app: one queued utterance at a time, using an
// installed on-device Supertonic neural voice pack (sherpa-onnx) when selected and available,
// with automatic transparent fallback to the OS's built-in speech synthesiser (macOS `say`,
// Windows `System.Speech`, Linux `spd-say`/`espeak-ng`) so nothing leaves the computer and
// `start`/`done` events fire deterministically.
//
// Both neural WAVs and macOS metered `say -o wav` share one WAV playback pipeline with real
// 24-band FFT spectrum rows (`heights()` from `src/tui/levels.ts`), N+1 prefetch, and seamless
// `flush: true` handoff while outgoing audio continues playing.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { heights, type Levels, levelsOf, Meter } from "../../src/tui/levels.ts";
import type { NeuralTtsBackend } from "./neural-tts.ts";
import type { VoicePackSpec } from "./voice-models.ts";

const ZERO_BARS: readonly number[] = Object.freeze(Array.from({ length: 24 }, () => 0));

export type SpeechEvent =
	| { type: "start"; id?: string }
	| { type: "pulse"; id?: string }
	| { type: "bars"; id?: string; bars: number[] }
	| { type: "done"; id?: string; error?: string };

export interface SpeakOptions {
	id?: string;
	language?: string;
	flush?: boolean;
}

interface QueuedUtterance {
	id?: string;
	text: string;
	language?: string;
}

export interface SpeechCommand {
	file: string;
	args: string[];
	stdin: string;
	env?: NodeJS.ProcessEnv;
}

type PrepOutcome =
	| { kind: "wav"; wav: string; levels?: Levels; neural: boolean }
	| { kind: "fallback" }
	| { kind: "cancelled" }
	| { kind: "error"; error: string };

interface PendingPrep {
	item: QueuedUtterance;
	generation: number;
	cancel: () => void;
	promise: Promise<PrepOutcome>;
}

interface ActiveSlot {
	id?: string;
	child?: ChildProcess;
	winAbort?: () => void;
	cancelPrep?: () => void;
	barTimer?: ReturnType<typeof setInterval>;
	emittedBars?: boolean;
	wav?: string;
	playing?: boolean;
}

const LOCALE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_SPEECH_CHARS = 4_000;
const NOT_HERE = "On-device speech synthesis is not available on this system.";

/** Strip control characters and collapse runs of whitespace before passing text to the speech engine. */
export function cleanSpeechText(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SPEECH_CHARS);
}

/** Validate an optional BCP-47 language tag (`fr-FR`, `en`, `de-DE`). */
export function cleanSpeechLanguage(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	return LOCALE_RE.test(trimmed) ? trimmed : undefined;
}

let macVoicesCache: Array<{ name: string; locale: string }> | undefined;

function macVoices(): Array<{ name: string; locale: string }> {
	if (macVoicesCache) return macVoicesCache;
	try {
		const out = execFileSync("/usr/bin/say", ["-v", "?"], { encoding: "utf8", timeout: 3000 });
		const list: Array<{ name: string; locale: string }> = [];
		for (const line of out.split(/\r?\n/)) {
			const m = /^(.+?)\s+([a-z]{2,3}_[A-Za-z0-9_]+)\s+#/.exec(line);
			if (m) list.push({ name: m[1].trim(), locale: m[2].replace(/_/g, "-").toLowerCase() });
		}
		macVoicesCache = list;
		return list;
	} catch {
		macVoicesCache = [];
		return [];
	}
}

/** Pick a clean system voice on macOS matching `language` (exact locale first, then base language; avoids novelty voices with parentheses). */
export function pickMacVoice(language: string | undefined, voices: Array<{ name: string; locale: string }>): string | undefined {
	if (!language) return undefined;
	const wanted = language.toLowerCase();
	const base = wanted.split("-")[0];
	const natural = (v: { name: string }) => !v.name.includes("(");
	return (
		voices.find((v) => v.locale === wanted && natural(v))?.name ??
		voices.find((v) => v.locale === wanted)?.name ??
		voices.find((v) => v.locale.split("-")[0] === base && natural(v))?.name ??
		voices.find((v) => v.locale.split("-")[0] === base)?.name
	);
}

function findCommand(candidates: readonly string[]): string | undefined {
	for (const bin of candidates) {
		try {
			execFileSync("which", [bin], { stdio: "ignore", timeout: 1500 });
			return bin;
		} catch {
			// Try the next installed tool.
		}
	}
	return undefined;
}

/** Resolve the OS-native command and stdin payload for one system-TTS utterance. */
export function resolveSpeechCommand(text: string, language?: string, platform = process.platform): SpeechCommand {
	const override = process.env.PINE_DESKTOP_SPEECH;
	if (override) {
		const argv = override.startsWith("[") ? (JSON.parse(override) as string[]).map(String) : [override];
		return { file: argv[0], args: argv.slice(1), stdin: text };
	}
	if (platform === "darwin") {
		const voice = pickMacVoice(language, macVoices());
		return { file: "/usr/bin/say", args: [...(voice ? ["-v", voice] : []), "-f", "-"], stdin: text };
	}
	if (platform === "win32") {
		const langFilter = language ? `$l='${language}'; $v=$s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like "$l*" } | Select-Object -First 1; if ($v) { $s.SelectVoice($v.VoiceInfo.Name) };` : "";
		const script = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ${langFilter} $t = [Console]::In.ReadToEnd(); if ($t) { $s.Speak($t) }`;
		return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", script], stdin: text };
	}
	if (platform === "linux") {
		const bin = findCommand(["spd-say", "espeak-ng", "espeak"]);
		if (!bin) throw new Error("Voice playback on Linux needs speech-dispatcher (spd-say) or espeak-ng installed.");
		if (bin === "spd-say") {
			return { file: bin, args: ["--wait", ...(language ? ["--language", language.split("-")[0]] : []), "--", text], stdin: "" };
		}
		return { file: bin, args: [...(language ? ["-v", language.split("-")[0]] : []), "--stdin"], stdin: text };
	}
	throw new Error(NOT_HERE);
}

/** Encode mono Float32 PCM samples (`-1..1`) into a standard 16-bit PCM RIFF/WAVE buffer. */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Buffer {
	const dataBytes = samples.length * 2;
	const buf = Buffer.allocUnsafe(44 + dataBytes);
	buf.write("RIFF", 0, "ascii");
	buf.writeUInt32LE(36 + dataBytes, 4);
	buf.write("WAVE", 8, "ascii");
	buf.write("fmt ", 12, "ascii");
	buf.writeUInt32LE(16, 16); // PCM fmt chunk size
	buf.writeUInt16LE(1, 20); // PCM linear format
	buf.writeUInt16LE(1, 22); // mono
	buf.writeUInt32LE(sampleRate, 24);
	buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
	buf.writeUInt16LE(2, 32); // block align
	buf.writeUInt16LE(16, 34); // bits per sample
	buf.write("data", 36, "ascii");
	buf.writeUInt32LE(dataBytes, 40);
	let offset = 44;
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]));
		const v = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)));
		buf.writeInt16LE(v, offset);
		offset += 2;
	}
	return buf;
}

let linuxWavPlayerCache: string | null | undefined;

/** Resolve the OS-native command that plays a mono PCM WAV file synchronously. */
export function resolveWavPlayerCommand(wavPath: string, platform = process.platform): Omit<SpeechCommand, "stdin"> | undefined {
	const override = process.env.PINE_DESKTOP_WAV_PLAYER;
	if (override) {
		const argv = override.startsWith("[") ? (JSON.parse(override) as string[]).map(String) : [override];
		return { file: argv[0], args: [...argv.slice(1), wavPath] };
	}
	if (platform === "darwin") {
		return { file: "/usr/bin/afplay", args: [wavPath] };
	}
	if (platform === "win32") {
		return {
			file: "powershell.exe",
			args: ["-NoProfile", "-NonInteractive", "-Command", "(New-Object System.Media.SoundPlayer $env:PINE_WAV).PlaySync()"],
			env: { ...process.env, PINE_WAV: wavPath },
		};
	}
	if (platform === "linux") {
		if (linuxWavPlayerCache === undefined) {
			linuxWavPlayerCache = findCommand(["paplay", "pw-play", "aplay"]) ?? null;
		}
		if (!linuxWavPlayerCache) return undefined;
		if (linuxWavPlayerCache === "aplay") return { file: "aplay", args: ["-q", wavPath] };
		return { file: linuxWavPlayerCache, args: [wavPath] };
	}
	return undefined;
}

function measureLevels(samples: Float32Array, sampleRate: number): Levels | undefined {
	if (!samples.length || sampleRate < 2000 || sampleRate > 400_000) return undefined;
	const meter = new Meter(sampleRate);
	for (let i = 0; i < samples.length; i++) meter.add(samples[i]);
	return meter.done();
}

function unlinkQuiet(file?: string): void {
	if (!file) return;
	try {
		fs.rmSync(file, { force: true });
	} catch {
		// Temp file already cleaned up.
	}
}

function killChild(child: ChildProcess, cleanupFile?: string): void {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
		unlinkQuiet(cleanupFile);
		return;
	}
	try {
		child.kill("SIGTERM");
	} catch {
		// Process already exited.
	}
	// On POSIX, unlinking an open file removes the directory entry immediately while letting
	// the exiting audio process keep its FD cleanly; prevents temp WAV leaks.
	if (process.platform !== "win32") {
		unlinkQuiet(cleanupFile);
	}
	const killer = setTimeout(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			// Already gone.
		}
		unlinkQuiet(cleanupFile);
	}, 250);
	killer.unref();
	child.once("exit", () => {
		clearTimeout(killer);
		unlinkQuiet(cleanupFile);
	});
}

function collectStderr(child: ChildProcess): () => string {
	let buf = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		if (buf.length < 512) buf += chunk.toString("utf8");
	});
	return () => buf.trim();
}

function watchChild(
	child: ChildProcess,
	label: string,
	stderr: () => string,
	finish: (error?: string, spawnError?: boolean) => void,
): void {
	child.once("error", (err) => finish(err.message, true));
	child.once("exit", (code, signal) => {
		if (signal === "SIGTERM" || signal === "SIGKILL") finish();
		else if (code && code !== 0) finish(stderr() || `${label} exited with code ${code}.`);
		else finish();
	});
}

const WIN_WAV_LOOP_SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	"[Console]::Out.WriteLine('READY')",
	"[Console]::Out.Flush()",
	"while ($null -ne ($line = [Console]::In.ReadLine())) {",
	"  if ([string]::IsNullOrWhiteSpace($line)) { continue }",
	"  try {",
	"    $p = New-Object System.Media.SoundPlayer $line",
	"    $p.PlaySync()",
	"    $p.Dispose()",
	"    [Console]::Out.WriteLine('DONE')",
	"  } catch {",
	"    [Console]::Out.WriteLine('ERR:' + $_.Exception.Message)",
	"  }",
	"  [Console]::Out.Flush()",
	"}",
].join("; ");

/**
 * Persistent Windows PowerShell WAV player avoiding a cold-start `powershell.exe` launch on every
 * spoken sentence. Killed immediately on `abort()` to interrupt `PlaySync()` with minimal latency.
 */
class PersistentWinWavPlayer {
	private child?: ChildProcess;
	private readyPromise?: Promise<void>;
	private stdoutBuf = "";
	private pendingDone?: { resolve: () => void; reject: (err: Error) => void };

	private ensureStarted(): Promise<void> {
		if (this.child && this.readyPromise && !this.child.killed && this.child.exitCode === null) {
			return this.readyPromise;
		}
		this.abort();
		const child = spawn(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", WIN_WAV_LOOP_SCRIPT],
			{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
		);
		this.child = child;
		this.stdoutBuf = "";

		let resolveReady!: () => void;
		let rejectReady!: (err: Error) => void;
		let isReady = false;
		const readyPromise = new Promise<void>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});
		this.readyPromise = readyPromise;

		const failAll = (err: Error) => {
			if (!isReady) {
				isReady = true;
				rejectReady(err);
			}
			const pending = this.pendingDone;
			this.pendingDone = undefined;
			pending?.reject(err);
			if (this.child === child) {
				this.child = undefined;
				this.readyPromise = undefined;
			}
		};

		child.stdout?.on("data", (chunk: Buffer) => {
			this.stdoutBuf += chunk.toString("utf8");
			let nl: number;
			while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
				const line = this.stdoutBuf.slice(0, nl).trim();
				this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
				if (line === "READY" && !isReady) {
					isReady = true;
					resolveReady();
				} else if (line === "DONE") {
					const pending = this.pendingDone;
					this.pendingDone = undefined;
					pending?.resolve();
				} else if (line.startsWith("ERR:")) {
					const pending = this.pendingDone;
					this.pendingDone = undefined;
					pending?.reject(new Error(line.slice(4).trim() || "Windows WAV playback failed."));
				}
			}
		});
		child.once("error", (err) => failAll(err));
		child.once("exit", (code, signal) => {
			failAll(new Error(signal ? `stopped (${signal})` : `Windows WAV player exited (${code ?? 0})`));
		});
		return readyPromise;
	}

	async play(wavPath: string, onPlaying: () => void): Promise<void> {
		await this.ensureStarted();
		const child = this.child;
		if (!child?.stdin || child.killed || child.exitCode !== null) {
			throw new Error("Windows WAV player is not running.");
		}
		return new Promise<void>((resolve, reject) => {
			this.pendingDone = { resolve, reject };
			onPlaying();
			child.stdin!.write(`${wavPath}\n`, "utf8", (err) => {
				if (err) {
					const pending = this.pendingDone;
					this.pendingDone = undefined;
					pending?.reject(err);
				}
			});
		});
	}

	abort(): void {
		const child = this.child;
		this.child = undefined;
		this.readyPromise = undefined;
		this.stdoutBuf = "";
		const pending = this.pendingDone;
		this.pendingDone = undefined;
		pending?.reject(new Error("aborted"));
		if (child) {
			try {
				child.kill("SIGKILL");
			} catch {
				// Already exited.
			}
		}
	}
}

export class DesktopSpeaker {
	private queue: QueuedUtterance[] = [];
	private active?: ActiveSlot;
	private prefetched?: PendingPrep;
	private winPlayer?: PersistentWinWavPlayer;
	private generation = 0;
	private readonly onEvent: (event: SpeechEvent) => void;
	private readonly resolveCmd: (text: string, language?: string) => SpeechCommand;
	private readonly neural?: NeuralTtsBackend;
	private readonly resolveWavPlayer: (wavPath: string) => Omit<SpeechCommand, "stdin"> | undefined;
	private readonly tempDir?: string;
	private readonly meteredMac: boolean;

	constructor(
		onEvent: (event: SpeechEvent) => void,
		resolveCmd: (text: string, language?: string) => SpeechCommand = resolveSpeechCommand,
		neural?: NeuralTtsBackend,
		resolveWavPlayer: (wavPath: string) => Omit<SpeechCommand, "stdin"> | undefined = resolveWavPlayerCommand,
		tempDir?: string,
	) {
		this.onEvent = onEvent;
		this.resolveCmd = resolveCmd;
		this.neural = neural;
		this.resolveWavPlayer = resolveWavPlayer;
		this.tempDir = tempDir;
		this.meteredMac = process.platform === "darwin" && resolveCmd === resolveSpeechCommand && !process.env.PINE_DESKTOP_SPEECH;
		if (tempDir && fs.existsSync(tempDir)) {
			try {
				for (const name of fs.readdirSync(tempDir)) {
					if (name.endsWith(".wav")) unlinkQuiet(path.join(tempDir, name));
				}
			} catch {
				// Best-effort cleanup of stale temp WAVs from prior crashes.
			}
		}
	}

	speak(rawText: string, options?: SpeakOptions): void {
		const text = cleanSpeechText(rawText);
		const id = cleanSpeechText(options?.id).slice(0, 128) || undefined;
		if (!text) {
			if (id) this.emitDone(id);
			return;
		}
		const language = cleanSpeechLanguage(options?.language);
		if (options?.flush) {
			if (this.active?.playing && this.canPrep(language)) {
				// Seamless replacement: keep current audio playing while the next utterance synthesizes,
				// then hand off directly to WAV playback with zero silent gap once ready.
				const oldSlot = this.active;
				const mine = this.generation;
				this.queue.length = 0;
				this.cancelPrefetch();
				const item: QueuedUtterance = { id, text, language };
				this.queue.push(item);
				const prep = this.startPrep(item, mine);
				this.prefetched = prep;
				void prep.promise.then((outcome) => {
					if (this.generation !== mine || this.active !== oldSlot || this.prefetched !== prep) return;
					if (outcome.kind === "cancelled") return;
					this.active = undefined;
					this.teardownActive(oldSlot);
					this.pump();
				});
				return;
			}
			this.stop();
		}
		this.queue.push({ id, text, language });
		if (!this.active) this.pump();
		else this.maybePrefetchNext(this.generation);
	}

	stop(): void {
		this.generation++;
		this.cancelPrefetch();
		const dropped = this.queue.splice(0);
		const current = this.active;
		this.active = undefined;
		if (current) this.teardownActive(current);
		for (const item of dropped) {
			if (item.id) this.emitDone(item.id);
		}
	}

	/** Release persistent helper resources when the app is closing or a session is discarded. */
	dispose(): void {
		this.stop();
		this.winPlayer?.abort();
		this.winPlayer = undefined;
	}

	private emitDone(id?: string, error?: string): void {
		this.onEvent({ type: "done", ...(id ? { id } : {}), ...(error ? { error } : {}) });
	}

	private usesPersistentWinPlayer(): boolean {
		return (
			process.platform === "win32" &&
			this.resolveWavPlayer === resolveWavPlayerCommand &&
			!process.env.PINE_DESKTOP_WAV_PLAYER
		);
	}

	private canPlayWav(): boolean {
		return this.usesPersistentWinPlayer() || this.resolveWavPlayer("probe.wav") !== undefined;
	}

	private resolveNeuralPack(language?: string): VoicePackSpec | undefined {
		if (!this.neural || !this.canPlayWav()) return undefined;
		return this.neural.resolvePack(language);
	}

	private canPrep(language?: string): boolean {
		return this.resolveNeuralPack(language) !== undefined || this.meteredMac;
	}

	private makeTempWavPath(): string {
		const dir = this.tempDir ?? os.tmpdir();
		if (this.tempDir) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		return path.join(dir, `pine-speech-${process.pid}-${crypto.randomBytes(6).toString("hex")}.wav`);
	}

	private teardownActive(slot: ActiveSlot, error?: string): void {
		if (slot.barTimer) clearInterval(slot.barTimer);
		if (slot.cancelPrep) {
			slot.cancelPrep();
			slot.cancelPrep = undefined;
		}
		if (slot.winAbort) {
			slot.winAbort();
			unlinkQuiet(slot.wav);
		} else if (slot.child) {
			killChild(slot.child, slot.wav);
		} else {
			unlinkQuiet(slot.wav);
		}
		this.emitDone(slot.id, error);
	}

	private cancelPrefetch(): void {
		const p = this.prefetched;
		if (!p) return;
		this.prefetched = undefined;
		p.cancel();
	}

	private startMacPrep(item: QueuedUtterance, gen: number): PendingPrep {
		const wav = this.makeTempWavPath();
		const voice = pickMacVoice(item.language, macVoices());
		const args = [...(voice ? ["-v", voice] : []), "-o", wav, "--file-format=WAVE", "--data-format=LEI16@22050", "-f", "-"];
		const child = spawn("/usr/bin/say", args, { stdio: ["pipe", "ignore", "pipe"] });
		const stderr = collectStderr(child);
		let cancelled = false;
		const cancel = () => {
			if (cancelled) return;
			cancelled = true;
			killChild(child, wav);
		};
		const promise = new Promise<PrepOutcome>((resolve) => {
			child.stdin?.end(item.text, "utf8");
			child.once("error", (err) => {
				unlinkQuiet(wav);
				resolve(cancelled || this.generation !== gen ? { kind: "cancelled" } : { kind: "error", error: err.message });
			});
			child.once("exit", (code, signal) => {
				if (cancelled || this.generation !== gen || signal === "SIGTERM" || signal === "SIGKILL") {
					unlinkQuiet(wav);
					resolve({ kind: "cancelled" });
					return;
				}
				if (code && code !== 0) {
					unlinkQuiet(wav);
					resolve({ kind: "error", error: stderr() || `Speech synthesiser exited with code ${code}.` });
					return;
				}
				void levelsOf(fs.createReadStream(wav))
					.catch(() => undefined)
					.then((levels) => {
						if (cancelled || this.generation !== gen) {
							unlinkQuiet(wav);
							resolve({ kind: "cancelled" });
							return;
						}
						resolve({ kind: "wav", wav, levels, neural: false });
					});
			});
		});
		return { item, generation: gen, cancel, promise };
	}

	private startNeuralPrep(item: QueuedUtterance, pack: VoicePackSpec, gen: number): PendingPrep {
		let cancelled = false;
		let producedWav: string | undefined;
		let fallbackPrep: PendingPrep | undefined;
		const cancel = () => {
			if (cancelled) return;
			cancelled = true;
			fallbackPrep?.cancel();
			if (producedWav) {
				unlinkQuiet(producedWav);
				producedWav = undefined;
			}
		};
		const promise = (async (): Promise<PrepOutcome> => {
			try {
				const result = await this.neural!.synthesize(pack, item.text, item.language, () => !cancelled && this.generation === gen);
				if (cancelled || this.generation !== gen || result?.aborted) {
					return { kind: "cancelled" };
				}
				if (result && result.samples.length > 0 && result.sampleRate > 0) {
					const wav = this.makeTempWavPath();
					try {
						fs.writeFileSync(wav, encodeWavPcm16(result.samples, result.sampleRate), { mode: 0o600 });
					} catch {
						unlinkQuiet(wav);
						return this.fallbackPrepAfterNeural(item, gen, () => cancelled, (p) => {
							fallbackPrep = p;
						});
					}
					if (cancelled || this.generation !== gen) {
						unlinkQuiet(wav);
						return { kind: "cancelled" };
					}
					producedWav = wav;
					const levels = measureLevels(result.samples, result.sampleRate);
					return { kind: "wav", wav, levels, neural: true };
				}
				return this.fallbackPrepAfterNeural(item, gen, () => cancelled, (p) => {
					fallbackPrep = p;
				});
			} catch (err) {
				console.warn("[pine:speech] neural synthesis error:", err);
				if (cancelled || this.generation !== gen) return { kind: "cancelled" };
				return this.fallbackPrepAfterNeural(item, gen, () => cancelled, (p) => {
					fallbackPrep = p;
				});
			}
		})();
		return { item, generation: gen, cancel, promise };
	}

	private async fallbackPrepAfterNeural(
		item: QueuedUtterance,
		gen: number,
		isCancelled: () => boolean,
		onMacPrep: (prep: PendingPrep) => void,
	): Promise<PrepOutcome> {
		if (isCancelled() || this.generation !== gen) return { kind: "cancelled" };
		if (this.meteredMac) {
			const mac = this.startMacPrep(item, gen);
			onMacPrep(mac);
			return mac.promise;
		}
		return { kind: "fallback" };
	}

	private startPrep(item: QueuedUtterance, gen: number): PendingPrep {
		const pack = this.resolveNeuralPack(item.language);
		if (pack) return this.startNeuralPrep(item, pack, gen);
		return this.startMacPrep(item, gen);
	}

	private maybePrefetchNext(mine: number): void {
		if (this.generation !== mine || this.prefetched || !this.queue.length) return;
		const next = this.queue[0];
		if (!this.canPrep(next.language)) return;
		this.prefetched = this.startPrep(next, mine);
	}

	private startBarsLoop(
		id: string | undefined,
		levels: Levels | undefined,
		mine: number,
		slot: ActiveSlot,
	): ReturnType<typeof setInterval> | undefined {
		if (!levels || levels.rows <= 0) return undefined;
		const startedAt = Date.now();
		const idPart = id ? { id } : {};
		const durationSec = levels.rows * levels.step;
		this.onEvent({ type: "bars", ...idPart, bars: heights(levels, 0) });
		slot.emittedBars = true;
		let sentZero = false;
		const timer = setInterval(() => {
			if (this.generation !== mine || this.active !== slot) return;
			const elapsed = (Date.now() - startedAt) / 1000;
			if (elapsed >= durationSec) {
				if (!sentZero) {
					sentZero = true;
					this.onEvent({ type: "bars", ...idPart, bars: [...ZERO_BARS] });
				}
				return;
			}
			this.onEvent({ type: "bars", ...idPart, bars: heights(levels, elapsed) });
		}, 60);
		timer.unref();
		return timer;
	}

	private pump(): void {
		if (this.active) return;
		const next = this.queue.shift();
		if (!next) return;
		const mine = this.generation;
		if (
			(this.prefetched && this.prefetched.item === next && this.prefetched.generation === mine) ||
			this.canPrep(next.language)
		) {
			void this.pumpWav(next, mine);
			return;
		}
		this.startSystem(next, mine);
	}

	private async pumpWav(next: QueuedUtterance, mine: number): Promise<void> {
		let prep: PendingPrep;
		if (this.prefetched && this.prefetched.item === next && this.prefetched.generation === mine) {
			prep = this.prefetched;
			this.prefetched = undefined;
		} else {
			this.cancelPrefetch();
			prep = this.startPrep(next, mine);
		}
		const slot: ActiveSlot = {
			id: next.id,
			cancelPrep: prep.cancel,
			playing: false,
		};
		this.active = slot;
		// Begin pre-synthesising the following sentence while this one prepares/plays.
		this.maybePrefetchNext(mine);

		const outcome = await prep.promise;
		if (this.generation !== mine || this.active !== slot) {
			if (outcome.kind === "wav") unlinkQuiet(outcome.wav);
			return;
		}
		slot.cancelPrep = undefined;

		if (outcome.kind === "cancelled") {
			this.active = undefined;
			this.emitDone(next.id);
			this.pump();
			return;
		}
		if (outcome.kind === "error") {
			this.active = undefined;
			this.emitDone(next.id, outcome.error);
			this.pump();
			return;
		}
		if (outcome.kind === "fallback") {
			this.active = undefined;
			this.startSystem(next, mine);
			return;
		}

		await this.playWav(next, slot, outcome, mine);
	}

	private async playWav(
		next: QueuedUtterance,
		slot: ActiveSlot,
		prepared: Extract<PrepOutcome, { kind: "wav" }>,
		mine: number,
	): Promise<void> {
		slot.wav = prepared.wav;

		if (this.usesPersistentWinPlayer()) {
			const player = (this.winPlayer ??= new PersistentWinWavPlayer());
			let started = false;
			slot.winAbort = () => player.abort();
			try {
				await player.play(prepared.wav, () => {
					if (this.generation !== mine || this.active !== slot) return;
					started = true;
					slot.playing = true;
					this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
					slot.barTimer = this.startBarsLoop(next.id, prepared.levels, mine, slot);
				});
			} catch (err) {
				if (this.generation !== mine || this.active !== slot) {
					unlinkQuiet(prepared.wav);
					return;
				}
				slot.winAbort = undefined;
				const emittedBars = slot.emittedBars === true;
				if (slot.barTimer) clearInterval(slot.barTimer);
				this.active = undefined;
				unlinkQuiet(prepared.wav);
				if (prepared.neural) {
					this.startSystem(next, mine, started, emittedBars);
				} else {
					this.emitDone(next.id, err instanceof Error ? err.message : String(err));
					this.pump();
				}
				return;
			}
			if (this.generation !== mine || this.active !== slot) {
				unlinkQuiet(prepared.wav);
				return;
			}
			// Normal completion: keep the persistent Windows player alive for the next utterance.
			slot.winAbort = undefined;
			this.active = undefined;
			this.teardownActive(slot);
			this.pump();
			return;
		}

		const cmd = this.resolveWavPlayer(prepared.wav);
		if (!cmd) {
			unlinkQuiet(prepared.wav);
			this.active = undefined;
			if (prepared.neural) {
				this.startSystem(next, mine);
			} else {
				this.emitDone(next.id, "No audio player available for WAV playback.");
				this.pump();
			}
			return;
		}

		const child = spawn(cmd.file, cmd.args, {
			stdio: ["ignore", "ignore", "pipe"],
			env: cmd.env ?? process.env,
			windowsHide: true,
		});
		slot.child = child;
		const stderr = collectStderr(child);
		let started = false;

		child.once("spawn", () => {
			if (this.generation !== mine || this.active !== slot || slot.child !== child) return;
			started = true;
			slot.playing = true;
			this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
			slot.barTimer = this.startBarsLoop(next.id, prepared.levels, mine, slot);
		});

		watchChild(child, "Audio player", stderr, (error, spawnError) => {
			if (this.generation !== mine || this.active !== slot || slot.child !== child) {
				unlinkQuiet(prepared.wav);
				return;
			}
			slot.child = undefined;
			if (spawnError && prepared.neural) {
				const emittedBars = slot.emittedBars === true;
				if (slot.barTimer) clearInterval(slot.barTimer);
				this.active = undefined;
				unlinkQuiet(prepared.wav);
				this.startSystem(next, mine, started, emittedBars);
				return;
			}
			this.active = undefined;
			this.teardownActive(slot, error);
			this.pump();
		});
	}

	private startSystem(next: QueuedUtterance, mine: number, alreadyStarted = false, resetBars = false): void {
		if (this.generation !== mine) return;
		if (resetBars) {
			this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: [...ZERO_BARS] });
		}
		let cmd: SpeechCommand;
		try {
			cmd = this.resolveCmd(next.text, next.language);
		} catch (e) {
			this.emitDone(next.id, e instanceof Error ? e.message : String(e));
			this.pump();
			return;
		}
		const child = spawn(cmd.file, cmd.args, {
			stdio: ["pipe", "ignore", "pipe"],
			env: cmd.env ?? process.env,
			windowsHide: true,
		});
		const stderr = collectStderr(child);
		const slot: ActiveSlot = { id: next.id, child, playing: true };
		this.active = slot;
		if (!alreadyStarted) this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
		if (cmd.stdin) child.stdin?.end(cmd.stdin, "utf8");
		else child.stdin?.end();

		watchChild(child, "Speech synthesiser", stderr, (error) => {
			if (this.generation !== mine || this.active !== slot || slot.child !== child) return;
			slot.child = undefined;
			this.active = undefined;
			this.emitDone(next.id, error);
			this.pump();
		});
	}
}
