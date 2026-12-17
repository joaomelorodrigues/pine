// On-device text-to-speech for the desktop app: one queued utterance at a time, using an
// installed on-device neural voice pack (sherpa-onnx, ADR 0012) when selected and available,
// with automatic silent fallback to the OS's built-in speech synthesiser (macOS `say`, Windows
// `System.Speech`, Linux `spd-say`/`espeak-ng`) so nothing leaves the computer and `start`/`done`
// events fire deterministically.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Levels, Meter } from "../../src/tui/levels.ts";
import type { NeuralTtsBackend, NeuralTtsResult } from "./neural-tts.ts";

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

export interface SpeechCommand {
	file: string;
	args: string[];
	stdin: string;
	env?: NodeJS.ProcessEnv;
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

interface ActivePlayback {
	id?: string;
	packId?: string;
	child?: ChildProcess;
	winAbort?: () => void;
	killTimer?: ReturnType<typeof setTimeout>;
	barsTimer?: ReturnType<typeof setInterval>;
	emittedBars?: boolean;
	tempFile?: string;
}

interface PrefetchedSynthesis {
	item: QueuedUtterance;
	generation: number;
	promise: Promise<NeuralTtsResult | null>;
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

function cleanupTempFile(file?: string): void {
	if (!file) return;
	try {
		fs.unlinkSync(file);
	} catch {
		// Already removed.
	}
}

export class DesktopSpeaker {
	private queue: QueuedUtterance[] = [];
	private active?: ActivePlayback;
	private prefetch?: PrefetchedSynthesis;
	private winPlayer?: PersistentWinWavPlayer;
	private generation = 0;
	private readonly onEvent: (event: SpeechEvent) => void;
	private readonly resolveCmd: (text: string, language?: string) => SpeechCommand;
	private readonly neural?: NeuralTtsBackend;
	private readonly resolveWavPlayer: (wavPath: string) => Omit<SpeechCommand, "stdin"> | undefined;
	private readonly tempDir?: string;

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
		if (tempDir && fs.existsSync(tempDir)) {
			try {
				for (const name of fs.readdirSync(tempDir)) {
					if (name.endsWith(".wav")) cleanupTempFile(path.join(tempDir, name));
				}
			} catch {
				// Best-effort cleanup of stale temp WAVs from prior crashes.
			}
		}
	}

	speak(rawText: string, options?: SpeakOptions): void {
		const text = cleanSpeechText(rawText);
		if (!text) return;
		const id = cleanSpeechText(options?.id).slice(0, 128) || undefined;
		const language = cleanSpeechLanguage(options?.language);
		if (options?.flush) this.stop();
		this.queue.push({ id, text, language });
		if (!this.active) {
			this.pump();
		} else {
			this.maybePrefetchNext(this.generation);
		}
	}

	stop(): void {
		this.generation++;
		this.prefetch = undefined;
		const dropped = this.queue.splice(0);
		const current = this.active;
		this.active = undefined;
		if (current) {
			if (current.killTimer) clearTimeout(current.killTimer);
			if (current.barsTimer) clearInterval(current.barsTimer);
			if (current.winAbort) {
				current.winAbort();
				cleanupTempFile(current.tempFile);
			} else if (current.child) {
				const child = current.child;
				try {
					child.kill("SIGTERM");
				} catch {
					// Process already exited.
				}
				// On POSIX, unlinking an open file removes the directory entry immediately while
				// letting the exiting audio process keep its FD cleanly; prevents temp leaks.
				if (process.platform !== "win32") {
					cleanupTempFile(current.tempFile);
				}
				const killer = setTimeout(() => {
					try {
						child.kill("SIGKILL");
					} catch {
						// Already gone.
					}
					cleanupTempFile(current.tempFile);
				}, 250);
				killer.unref();
				child.once("exit", () => {
					clearTimeout(killer);
					cleanupTempFile(current.tempFile);
				});
			} else {
				cleanupTempFile(current.tempFile);
			}
			this.onEvent({ type: "done", ...(current.id ? { id: current.id } : {}) });
		}
		for (const item of dropped) {
			if (item.id) this.onEvent({ type: "done", id: item.id });
		}
	}

	/** Release persistent helper resources when the app is closing. */
	dispose(): void {
		this.stop();
		this.winPlayer?.abort();
		this.winPlayer = undefined;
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

	private makeTempWavPath(): string {
		const dir = this.tempDir ?? os.tmpdir();
		if (this.tempDir) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		return path.join(dir, `pine-tts-${process.pid}-${crypto.randomBytes(6).toString("hex")}.wav`);
	}

	private maybePrefetchNext(mine: number): void {
		if (this.generation !== mine || this.prefetch || !this.neural || this.queue.length === 0) return;
		if (!this.canPlayWav()) return;
		const next = this.queue[0];
		const pack = this.neural.resolvePack(next.language);
		if (!pack) return;
		const promise = this.neural
			.synthesize(pack, next.text, next.language, () => this.generation === mine)
			.catch((err) => {
				console.warn("[pine:speech] prefetch synthesis failed:", err);
				return null;
			});
		this.prefetch = { item: next, generation: mine, promise };
	}

	private startBarsLoop(next: QueuedUtterance, levels: Levels | undefined, mine: number): ReturnType<typeof setInterval> | undefined {
		if (!levels || levels.rows <= 0) return undefined;
		const startedAt = Date.now();
		const stepMs = Math.max(50, Math.round(levels.step * 1000));
		const firstBars = Array.from(levels.data.subarray(0, levels.bands));
		this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: firstBars });
		if (this.active) this.active.emittedBars = true;
		let sentZero = false;
		const timer = setInterval(() => {
			if (this.generation !== mine) return;
			const idx = Math.floor((Date.now() - startedAt) / stepMs);
			if (idx >= levels.rows) {
				if (!sentZero) {
					sentZero = true;
					this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: [...ZERO_BARS] });
				}
				return;
			}
			const base = Math.max(0, idx) * levels.bands;
			const bars = Array.from(levels.data.subarray(base, base + levels.bands));
			this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars });
		}, stepMs);
		timer.unref();
		return timer;
	}

	private pump(): void {
		if (this.active) return;
		const next = this.queue.shift();
		if (!next) return;
		const mine = this.generation;

		const pack = this.neural?.resolvePack(next.language);
		if (pack && this.neural && this.canPlayWav()) {
			this.active = { id: next.id, packId: pack.id };
			void this.pumpNeural(next, pack, mine);
			return;
		}
		this.startSystem(next, mine);
	}

	private async pumpNeural(
		next: QueuedUtterance,
		pack: NonNullable<ReturnType<NeuralTtsBackend["resolvePack"]>>,
		mine: number,
	): Promise<void> {
		let wavPath: string | undefined;
		try {
			let result: NeuralTtsResult | null;
			if (this.prefetch && this.prefetch.item === next && this.prefetch.generation === mine) {
				const pending = this.prefetch.promise;
				this.prefetch = undefined;
				result = await pending;
			} else {
				result = await this.neural!.synthesize(pack, next.text, next.language, () => this.generation === mine);
			}
			if (this.generation !== mine) return;
			if (!result || result.aborted || !result.samples.length || result.sampleRate <= 0) {
				if (!result || !result.aborted) {
					this.active = undefined;
					this.startSystem(next, mine);
				}
				return;
			}

			wavPath = this.makeTempWavPath();
			try {
				fs.writeFileSync(wavPath, encodeWavPcm16(result.samples, result.sampleRate), { mode: 0o600 });
			} catch {
				cleanupTempFile(wavPath);
				this.active = undefined;
				this.startSystem(next, mine);
				return;
			}
			if (this.generation !== mine) {
				cleanupTempFile(wavPath);
				return;
			}

			const levels = measureLevels(result.samples, result.sampleRate);
			// Overlap synthesis of the next queued sentence while this WAV plays out loud.
			this.maybePrefetchNext(mine);

			if (this.usesPersistentWinPlayer()) {
				const player = (this.winPlayer ??= new PersistentWinWavPlayer());
				const file = wavPath;
				let started = false;
				this.active = {
					id: next.id,
					packId: pack.id,
					tempFile: file,
					winAbort: () => player.abort(),
				};
				try {
					await player.play(file, () => {
						if (this.generation !== mine || !this.active) return;
						started = true;
						this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
						this.active.barsTimer = this.startBarsLoop(next, levels, mine);
					});
				} catch {
					if (this.generation !== mine) {
						cleanupTempFile(file);
						return;
					}
					const emittedBars = this.active?.emittedBars === true;
					if (this.active?.barsTimer) clearInterval(this.active.barsTimer);
					this.active = undefined;
					cleanupTempFile(file);
					this.startSystem(next, mine, started, emittedBars);
					return;
				}
				if (this.generation !== mine) {
					cleanupTempFile(file);
					return;
				}
				if (this.active?.barsTimer) clearInterval(this.active.barsTimer);
				this.active = undefined;
				cleanupTempFile(file);
				this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}) });
				this.pump();
				return;
			}

			const cmd = this.resolveWavPlayer(wavPath);
			if (!cmd) {
				cleanupTempFile(wavPath);
				this.active = undefined;
				this.startSystem(next, mine);
				return;
			}

			const file = wavPath;
			const child = spawn(cmd.file, cmd.args, {
				stdio: ["ignore", "ignore", "pipe"],
				env: cmd.env ?? process.env,
				windowsHide: true,
			});
			let stderr = "";
			child.stderr?.on("data", (chunk: Buffer) => {
				if (stderr.length < 512) stderr += chunk.toString("utf8");
			});
			let started = false;
			this.active = { id: next.id, packId: pack.id, child, tempFile: file };

			child.once("spawn", () => {
				if (this.generation !== mine || this.active?.child !== child) return;
				started = true;
				this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
				this.active.barsTimer = this.startBarsLoop(next, levels, mine);
			});

			const finish = (error?: string, allowFallback = false) => {
				if (this.generation !== mine || this.active?.child !== child) {
					cleanupTempFile(file);
					return;
				}
				const emittedBars = this.active.emittedBars === true;
				if (this.active.killTimer) clearTimeout(this.active.killTimer);
				if (this.active.barsTimer) clearInterval(this.active.barsTimer);
				this.active = undefined;
				cleanupTempFile(file);
				if (allowFallback) {
					this.startSystem(next, mine, started, emittedBars);
					return;
				}
				this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), ...(error ? { error } : {}) });
				this.pump();
			};

			child.once("error", () => finish(undefined, true));
			child.once("exit", (code, signal) => {
				if (signal === "SIGTERM" || signal === "SIGKILL") finish();
				else if (code && code !== 0) finish(stderr.trim() || `Audio player exited with code ${code}.`);
				else finish();
			});
		} catch (err) {
			console.warn("[pine:speech] neural playback error:", err);
			cleanupTempFile(wavPath);
			if (this.generation === mine) {
				const emittedBars = this.active?.emittedBars === true;
				if (this.active?.barsTimer) clearInterval(this.active.barsTimer);
				this.active = undefined;
				this.startSystem(next, mine, false, emittedBars);
			}
		}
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
			this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), error: e instanceof Error ? e.message : String(e) });
			this.pump();
			return;
		}
		const child = spawn(cmd.file, cmd.args, {
			stdio: ["pipe", "ignore", "pipe"],
			env: cmd.env ?? process.env,
			windowsHide: true,
		});
		let stderr = "";
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 512) stderr += chunk.toString("utf8");
		});
		this.active = { id: next.id, child };
		if (!alreadyStarted) this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
		if (cmd.stdin) child.stdin?.end(cmd.stdin, "utf8");
		else child.stdin?.end();

		const finish = (error?: string) => {
			if (this.generation !== mine || this.active?.child !== child) return;
			if (this.active.killTimer) clearTimeout(this.active.killTimer);
			this.active = undefined;
			this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), ...(error ? { error } : {}) });
			this.pump();
		};

		child.once("error", (err) => finish(err.message));
		child.once("exit", (code, signal) => {
			if (signal === "SIGTERM" || signal === "SIGKILL") finish();
			else if (code && code !== 0) finish(stderr.trim() || `Speech synthesiser exited with code ${code}.`);
			else finish();
		});
	}
}
