// On-device text-to-speech for the desktop app: one queued utterance at a time, using the OS's
// built-in speech synthesiser (macOS `say`, Windows `System.Speech`, Linux `spd-say`/`espeak-ng`)
// so nothing leaves the computer and `start`/`done` events fire deterministically.
// On macOS, utterances are rendered to a short-lived temp WAV and played with `afplay` while
// real 24-band FFT spectrum rows (`src/tui/levels.ts`) stream alongside playback (with the next
// queued sentence pre-synthesised in parallel to keep inter-sentence gaps near zero).
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { heights, type Levels, levelsOf } from "../../src/tui/levels.ts";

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

/** Strip control characters and collapse runs of whitespace before passing text to the OS speech engine. */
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
}

function findLinuxCommand(): string | undefined {
	for (const bin of ["spd-say", "espeak-ng", "espeak"]) {
		try {
			execFileSync("which", [bin], { stdio: "ignore", timeout: 1500 });
			return bin;
		} catch {
			// Try the next installed synthesiser.
		}
	}
	return undefined;
}

/** Resolve the OS-native command and stdin payload for one utterance. */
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
		const bin = findLinuxCommand();
		if (!bin) throw new Error("Voice playback on Linux needs speech-dispatcher (spd-say) or espeak-ng installed.");
		if (bin === "spd-say") {
			return { file: bin, args: ["--wait", ...(language ? ["--language", language.split("-")[0]] : []), "--", text], stdin: "" };
		}
		return { file: bin, args: [...(language ? ["-v", language.split("-")[0]] : []), "--stdin"], stdin: text };
	}
	throw new Error(NOT_HERE);
}

interface PreparedMacAudio {
	wav: string;
	levels?: Levels;
}

interface PendingSynth {
	item: QueuedUtterance;
	child?: ChildProcess;
	wav: string;
	promise: Promise<PreparedMacAudio>;
}

const ZERO_BARS_24 = Array.from({ length: 24 }, () => 0);

function unlinkQuiet(file: string): void {
	try {
		fs.rmSync(file, { force: true });
	} catch {
		// Temp file already cleaned up.
	}
}

function killChild(child: ChildProcess): void {
	try {
		child.kill("SIGTERM");
	} catch {
		// Process already exited.
	}
	const killer = setTimeout(() => {
		try {
			child.kill("SIGKILL");
		} catch {
			// Already gone.
		}
	}, 500);
	killer.unref();
	child.once("exit", () => clearTimeout(killer));
}

export class DesktopSpeaker {
	private queue: QueuedUtterance[] = [];
	private active?: {
		id?: string;
		child?: ChildProcess;
		barTimer?: ReturnType<typeof setInterval>;
		wav?: string;
		playing?: boolean;
	};
	private prefetched?: PendingSynth;
	private generation = 0;
	private wavSeq = 0;
	private readonly onEvent: (event: SpeechEvent) => void;
	private readonly resolveCmd: (text: string, language?: string) => SpeechCommand;
	private readonly meteredMac: boolean;

	constructor(onEvent: (event: SpeechEvent) => void, resolveCmd: (text: string, language?: string) => SpeechCommand = resolveSpeechCommand) {
		this.onEvent = onEvent;
		this.resolveCmd = resolveCmd;
		this.meteredMac = resolveCmd === resolveSpeechCommand && process.platform === "darwin" && !process.env.PINE_DESKTOP_SPEECH;
	}

	speak(rawText: string, options?: SpeakOptions): void {
		const text = cleanSpeechText(rawText);
		const id = cleanSpeechText(options?.id).slice(0, 128) || undefined;
		if (!text) {
			if (id) this.onEvent({ type: "done", id });
			return;
		}
		const language = cleanSpeechLanguage(options?.language);
		if (options?.flush) {
			if (this.meteredMac && this.active?.playing) {
				// Seamless replacement: keep current audio playing while the next utterance synthesizes,
				// then hand off directly to afplay with zero silent gap once the new WAV is ready.
				const oldSlot = this.active;
				const mine = this.generation;
				this.queue.length = 0;
				this.cancelPrefetch();
				const item: QueuedUtterance = { id, text, language };
				this.queue.push(item);
				const synth = this.startMacSynth(item, mine);
				this.prefetched = synth;
				void synth.promise.then(
					() => {
						if (this.generation !== mine || this.active !== oldSlot) return;
						this.active = undefined;
						if (oldSlot.barTimer) clearInterval(oldSlot.barTimer);
						if (oldSlot.child) killChild(oldSlot.child);
						if (oldSlot.wav) unlinkQuiet(oldSlot.wav);
						this.onEvent({ type: "done", ...(oldSlot.id ? { id: oldSlot.id } : {}) });
						this.pump();
					},
					() => {},
				);
				return;
			}
			this.stop();
		}
		this.queue.push({ id, text, language });
		if (!this.active) this.pump();
		else if (this.meteredMac) this.maybePrefetchNext();
	}

	stop(): void {
		this.generation++;
		this.queue.length = 0;
		this.cancelPrefetch();
		const current = this.active;
		if (!current) return;
		this.active = undefined;
		if (current.barTimer) clearInterval(current.barTimer);
		if (current.child) killChild(current.child);
		if (current.wav) unlinkQuiet(current.wav);
		this.onEvent({ type: "done", ...(current.id ? { id: current.id } : {}) });
	}

	private cancelPrefetch(): void {
		const p = this.prefetched;
		if (!p) return;
		this.prefetched = undefined;
		if (p.child) killChild(p.child);
		unlinkQuiet(p.wav);
	}

	private startMacSynth(item: QueuedUtterance, gen: number): PendingSynth {
		const wav = path.join(os.tmpdir(), `pine-speech-${process.pid}-${++this.wavSeq}.wav`);
		const voice = pickMacVoice(item.language, macVoices());
		const args = [...(voice ? ["-v", voice] : []), "-o", wav, "--file-format=WAVE", "--data-format=LEI16@22050", "-f", "-"];
		const pending: PendingSynth = { item, wav, promise: Promise.resolve({ wav }) };
		pending.promise = new Promise<PreparedMacAudio>((resolve, reject) => {
			const child = spawn("/usr/bin/say", args, { stdio: ["pipe", "ignore", "pipe"] });
			pending.child = child;
			let stderr = "";
			child.stderr?.on("data", (chunk: Buffer) => {
				if (stderr.length < 512) stderr += chunk.toString("utf8");
			});
			child.stdin?.end(item.text, "utf8");
			child.once("error", (err) => {
				pending.child = undefined;
				unlinkQuiet(wav);
				reject(err);
			});
			child.once("exit", (code, signal) => {
				pending.child = undefined;
				if (this.generation !== gen || signal === "SIGTERM" || signal === "SIGKILL") {
					unlinkQuiet(wav);
					reject(new Error("cancelled"));
					return;
				}
				if (code && code !== 0) {
					unlinkQuiet(wav);
					reject(new Error(stderr.trim() || `Speech synthesiser exited with code ${code}.`));
					return;
				}
				void levelsOf(fs.createReadStream(wav))
					.then((lv) => {
						if (this.generation !== gen) {
							unlinkQuiet(wav);
							reject(new Error("cancelled"));
							return;
						}
						resolve({ wav, levels: lv });
					})
					.catch(() => {
						if (this.generation !== gen) {
							unlinkQuiet(wav);
							reject(new Error("cancelled"));
							return;
						}
						resolve({ wav });
					});
			});
		});
		// Prevent unhandled rejection when cancelled via stop().
		pending.promise.catch(() => {});
		return pending;
	}

	private maybePrefetchNext(): void {
		if (this.prefetched || !this.queue.length) return;
		this.prefetched = this.startMacSynth(this.queue[0], this.generation);
	}

	private pump(): void {
		if (this.active) return;
		const next = this.queue.shift();
		if (!next) return;
		if (this.meteredMac) {
			void this.pumpMac(next);
			return;
		}
		const mine = this.generation;
		let cmd: SpeechCommand;
		try {
			cmd = this.resolveCmd(next.text, next.language);
		} catch (e) {
			this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), error: e instanceof Error ? e.message : String(e) });
			this.pump();
			return;
		}
		const child = spawn(cmd.file, cmd.args, { stdio: ["pipe", "ignore", "pipe"] });
		let stderr = "";
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 512) stderr += chunk.toString("utf8");
		});
		this.active = { id: next.id, child };
		this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
		if (cmd.stdin) child.stdin?.end(cmd.stdin, "utf8");
		else child.stdin?.end();

		const finish = (error?: string) => {
			if (this.generation !== mine || this.active?.child !== child) return;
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

	private async pumpMac(next: QueuedUtterance): Promise<void> {
		const mine = this.generation;
		let synth: PendingSynth;
		if (this.prefetched && this.prefetched.item === next) {
			synth = this.prefetched;
			this.prefetched = undefined;
		} else {
			this.cancelPrefetch();
			synth = this.startMacSynth(next, mine);
		}
		const slot: { id?: string; child?: ChildProcess; barTimer?: ReturnType<typeof setInterval>; wav?: string; playing?: boolean } = {
			id: next.id,
			child: synth.child,
			wav: synth.wav,
			playing: false,
		};
		this.active = slot;
		// Begin pre-synthesising the following sentence right away while this one prepares/plays.
		this.maybePrefetchNext();

		let prepared: PreparedMacAudio;
		try {
			prepared = await synth.promise;
		} catch (e) {
			if (this.generation !== mine || this.active !== slot) return;
			this.active = undefined;
			const msg = e instanceof Error ? e.message : String(e);
			this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), ...(msg && msg !== "cancelled" ? { error: msg } : {}) });
			this.pump();
			return;
		}
		if (this.generation !== mine || this.active !== slot) {
			unlinkQuiet(prepared.wav);
			return;
		}

		const player = spawn("/usr/bin/afplay", [prepared.wav], { stdio: ["ignore", "ignore", "pipe"] });
		slot.child = player;
		slot.playing = true;
		let stderr = "";
		player.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 512) stderr += chunk.toString("utf8");
		});
		const startedAt = Date.now();
		this.onEvent({ type: "start", ...(next.id ? { id: next.id } : {}) });
		if (prepared.levels) {
			const lv = prepared.levels;
			this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: heights(lv, 0) });
			slot.barTimer = setInterval(() => {
				if (this.generation !== mine || this.active !== slot) return;
				this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: heights(lv, (Date.now() - startedAt) / 1000) });
			}, 60);
		} else {
			this.onEvent({ type: "bars", ...(next.id ? { id: next.id } : {}), bars: ZERO_BARS_24 });
		}

		const finish = (error?: string) => {
			if (this.generation !== mine || this.active !== slot) return;
			if (slot.barTimer) clearInterval(slot.barTimer);
			this.active = undefined;
			unlinkQuiet(prepared.wav);
			this.onEvent({ type: "done", ...(next.id ? { id: next.id } : {}), ...(error ? { error } : {}) });
			this.pump();
		};

		player.once("error", (err) => finish(err.message));
		player.once("exit", (code, signal) => {
			if (signal === "SIGTERM" || signal === "SIGKILL") finish();
			else if (code && code !== 0) finish(stderr.trim() || `Audio player exited with code ${code}.`);
			else finish();
		});
	}
}
