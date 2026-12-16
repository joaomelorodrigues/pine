// On-device text-to-speech for the desktop app: one queued utterance at a time, using the OS's
// built-in speech synthesiser (macOS `say`, Windows `System.Speech`, Linux `spd-say`/`espeak-ng`)
// so nothing leaves the computer and `start`/`done` events fire deterministically.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";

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

export class DesktopSpeaker {
	private queue: QueuedUtterance[] = [];
	private active?: { id?: string; child: ChildProcess; killTimer?: ReturnType<typeof setTimeout> };
	private generation = 0;
	private readonly onEvent: (event: SpeechEvent) => void;
	private readonly resolveCmd: (text: string, language?: string) => SpeechCommand;

	constructor(onEvent: (event: SpeechEvent) => void, resolveCmd: (text: string, language?: string) => SpeechCommand = resolveSpeechCommand) {
		this.onEvent = onEvent;
		this.resolveCmd = resolveCmd;
	}

	speak(rawText: string, options?: SpeakOptions): void {
		const text = cleanSpeechText(rawText);
		if (!text) return;
		const id = cleanSpeechText(options?.id).slice(0, 128) || undefined;
		const language = cleanSpeechLanguage(options?.language);
		if (options?.flush) this.stop();
		this.queue.push({ id, text, language });
		if (!this.active) this.pump();
	}

	stop(): void {
		this.generation++;
		this.queue.length = 0;
		const current = this.active;
		if (!current) return;
		this.active = undefined;
		if (current.killTimer) clearTimeout(current.killTimer);
		try {
			current.child.kill("SIGTERM");
		} catch {
			// Process already exited.
		}
		const killer = setTimeout(() => {
			try {
				current.child.kill("SIGKILL");
			} catch {
				// Already gone.
			}
		}, 500);
		killer.unref();
		current.child.once("exit", () => clearTimeout(killer));
		this.onEvent({ type: "done", ...(current.id ? { id: current.id } : {}) });
	}

	private pump(): void {
		if (this.active) return;
		const next = this.queue.shift();
		if (!next) return;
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
