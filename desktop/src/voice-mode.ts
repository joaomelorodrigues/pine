// Open-app Voice Mode controller (ADR 0010): hands-free conversational loop on a single active tab.
//
// Strict boundary with dictation (`Composer.tsx`):
// - Dictation (`Mic`) stages text into the draft and NEVER auto-sends.
// - Voice Mode (`AudioLines`) is an explicit, visible opt-in session that auto-sends finalised
//   speech, keeps the microphone active while the agent works (so you can steer by voice until
//   spoken output starts), streams assistant replies sentence-by-sentence into on-device TTS
//   (`bridge.speak`), and automatically re-arms listening when playback finishes.
// - While a tool approval card is open (`tab.approvals.size > 0`), the mic is quietly left unarmed
//   (flat idle `sound-bars`, no intrusive pause modal) and resumes naturally once resolved.
import { bridge } from "./bridge.ts";
import { store, type Tab } from "./model.ts";
import { detectSpeechLanguage, isVoiceExitCommand, silenceDelayFor, SpeechChunker } from "./voice-speech.ts";

export type VoiceModePhase = "off" | "idle" | "starting" | "listening" | "speaking";

export interface VoiceModeSnapshot {
	tab?: Tab;
	phase: VoiceModePhase;
	muted: boolean;
	errorPaused: boolean;
	note: string;
	/** True when an approval is open and the mic is quietly held unarmed until resolved. */
	waitingApproval: boolean;
}

export interface VoiceMeterSnapshot {
	/** Live 24-band FFT spectrum (0..255 each, matching `src/tui/levels.ts`) when provided natively. */
	liveBars: readonly number[] | null;
	/** Normalised live microphone amplitude above adaptive noise floor (0..1, fallback when no FFT bars). */
	micLevel: number;
	/** Timestamp (ms) of the latest mic level event. */
	micLevelAt: number;
	/** True once the active platform's native voice helper has emitted real mic levels. */
	hasMicLevel: boolean;
	/** Timestamp (ms) of the latest spoken word/partial update from STT. */
	voicePulseAt: number;
	/** Monotonic counter incremented on each STT partial change. */
	voicePulseSeq: number;
	/** Timestamp (ms) of the latest real TTS word/range pulse. */
	speechPulseAt: number;
	/** Monotonic counter incremented on each TTS word/range pulse. */
	speechPulseSeq: number;
	/** True once the active platform's native TTS engine has emitted real word pulses. */
	hasSpeechPulse: boolean;
}

const VOICE_PLATFORMS = ["darwin", "win32", "linux", "android", "ios"];
const REARM_DELAY_MS = 350;
const ERROR_REARM_DELAY_MS = 750;
const MAX_EMPTY_REARMS = 6;
const MAX_TRANSIENT_ERRORS = 2;
const ZERO_BARS: readonly number[] = Object.freeze(Array.from({ length: 24 }, () => 0));

export function supportsVoiceMode(platform: string): boolean {
	return VOICE_PLATFORMS.includes(platform);
}

class VoiceModeController {
	private tab?: Tab;
	private phase: VoiceModePhase = "off";
	private muted = false;
	private note = "";
	private listeners = new Set<() => void>();
	private meterListeners = new Set<() => void>();
	private offVoice?: () => void;
	private offSpeech?: () => void;
	private offTab?: () => void;
	private rearmTimer?: ReturnType<typeof setTimeout>;
	private silenceTimer?: ReturnType<typeof setTimeout>;
	private lastPartial = "";
	private chunker = new SpeechChunker();
	private activeTask?: number;
	private replyLanguage?: string;
	private exitAfterSpeech = false;
	private spokenIds = new Set<string>();
	private uttSeq = 0;
	private speechGen = 0;
	private emptyRearms = 0;
	private consecutiveErrors = 0;
	private errorPaused = false;
	private draftBase = "";
	private listeningActive = false;
	private onBeforeStart?: () => Promise<void> | void;
	private liveBars: readonly number[] | null = null;
	private hasLiveBars = false;
	private micLevel = 0;
	private micLevelAt = 0;
	private micFloor = -1;
	private hasMicLevel = false;
	private voicePulseAt = 0;
	private voicePulseSeq = 0;
	private speechPulseAt = 0;
	private speechPulseSeq = 0;
	private hasSpeechPulse = false;
	private cachedSnapshot: VoiceModeSnapshot = {
		tab: undefined,
		phase: "off",
		muted: false,
		errorPaused: false,
		note: "",
		waitingApproval: false,
	};
	private cachedMeter: VoiceMeterSnapshot = {
		liveBars: null,
		micLevel: 0,
		micLevelAt: 0,
		hasMicLevel: false,
		voicePulseAt: 0,
		voicePulseSeq: 0,
		speechPulseAt: 0,
		speechPulseSeq: 0,
		hasSpeechPulse: false,
	};

	constructor() {
		// Wire live streaming hooks from Store (model.ts).
		store.voiceHooks = {
			onDelta: (tab, task, text) => this.handleDelta(tab, task, text),
			onMessageEnd: (tab, task, stopReason, voiceStop) => this.handleMessageEnd(tab, task, stopReason, voiceStop),
			onTabClosed: (tab) => {
				if (this.tab === tab) this.stop();
			},
		};
	}

	/** Allow Composer dictation to release cleanly when Voice Mode starts (and vice versa). */
	registerDictationRelease(fn: () => Promise<void> | void): void {
		this.onBeforeStart = fn;
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	snapshot(): VoiceModeSnapshot {
		return this.cachedSnapshot;
	}

	/** High-frequency meter subscription (~15 Hz) isolated so only VoiceStrip bars re-render. */
	subscribeMeter(fn: () => void): () => void {
		this.meterListeners.add(fn);
		return () => this.meterListeners.delete(fn);
	}

	meterSnapshot(): VoiceMeterSnapshot {
		return this.cachedMeter;
	}

	isActive(tab?: Tab): boolean {
		return tab ? this.tab === tab && this.phase !== "off" : this.phase !== "off";
	}

	toggle(tab: Tab): void {
		if (this.tab === tab && this.phase !== "off") {
			this.stop();
			return;
		}
		void this.start(tab);
	}

	async start(tab: Tab): Promise<void> {
		if (!supportsVoiceMode(store.platform)) {
			store.flash("Voice Mode needs the Pine app on macOS, Windows, Linux, Android or iOS, which run speech on the device itself.");
			return;
		}
		if (this.phase !== "off") await this.stop();
		await this.onBeforeStart?.();

		this.tab = tab;
		this.phase = "idle";
		this.muted = false;
		this.note = "";
		this.emptyRearms = 0;
		this.consecutiveErrors = 0;
		this.errorPaused = false;
		this.lastPartial = "";
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.exitAfterSpeech = false;
		this.chunker.reset();
		this.spokenIds.clear();
		this.speechGen++;
		this.resetMeter();

		this.offVoice = bridge.onVoice((ev: { type: string; text?: string; state?: string; error?: string; level?: number }) => this.handleVoiceEvent(ev));
		this.offSpeech = bridge.onSpeech((ev: { type: string; id?: string; error?: string }) => this.handleSpeechEvent(ev));
		this.offTab = tab.subscribe(() => this.handleTabState(tab));

		if (tab.approvals.size > 0) {
			this.emit();
			return;
		}
		await this.armMic();
	}

	stop(): Promise<void> {
		if (this.phase === "off" && !this.tab) return Promise.resolve();
		this.clearRearm();
		this.clearSilence();
		this.speechGen++;
		this.spokenIds.clear();
		this.chunker.reset();
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.exitAfterSpeech = false;
		this.tab = undefined;
		this.phase = "off";
		this.muted = false;
		this.note = "";
		this.emptyRearms = 0;
		this.consecutiveErrors = 0;
		this.errorPaused = false;
		this.lastPartial = "";
		this.resetMeter();
		const wasListening = this.listeningActive;
		this.listeningActive = false;
		this.offVoice?.();
		this.offVoice = undefined;
		this.offSpeech?.();
		this.offSpeech = undefined;
		this.offTab?.();
		this.offTab = undefined;
		const stopVoice = wasListening
			? bridge.voiceStop(true).catch(() => {}).then(() => new Promise<void>((r) => setTimeout(r, 200)))
			: Promise.resolve();
		void bridge.speakStop().catch(() => {});
		this.emit();
		return stopVoice;
	}

	/** Tap barge-in: immediately stop TTS playback and re-arm the microphone. */
	interrupt(): void {
		if (!this.tab || this.phase === "off") return;
		this.clearRearm();
		this.clearSilence();
		this.speechGen++;
		this.spokenIds.clear();
		this.chunker.reset();
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.exitAfterSpeech = false;
		void bridge.speakStop().catch(() => {});
		this.muted = false;
		this.consecutiveErrors = 0;
		this.errorPaused = false;
		this.micLevel = 0;
		this.emitMeter();
		if (this.tab.approvals.size > 0) {
			this.phase = "idle";
			this.emit();
			return;
		}
		void this.armMic();
	}

	/** Clear an error pause and re-arm the microphone. */
	retry(): void {
		if (!this.tab || this.phase === "off") return;
		this.errorPaused = false;
		this.consecutiveErrors = 0;
		this.muted = false;
		if (this.phase === "idle" && this.tab.approvals.size === 0 && this.spokenIds.size === 0) {
			void this.armMic();
		} else {
			this.emit();
		}
	}

	/** Toggle manual mic mute without exiting Voice Mode. */
	toggleMute(): void {
		if (!this.tab || this.phase === "off") return;
		if (this.errorPaused) {
			this.errorPaused = false;
			this.consecutiveErrors = 0;
			this.muted = false;
			if (this.phase === "idle" && this.tab.approvals.size === 0 && this.spokenIds.size === 0) {
				void this.armMic();
			} else {
				this.emit();
			}
			return;
		}
		this.muted = !this.muted;
		if (this.muted) {
			this.clearRearm();
			this.clearSilence();
			if (this.listeningActive) {
				this.listeningActive = false;
				void bridge.voiceStop(true).catch(() => {});
			}
			this.micLevel = 0;
			this.emitMeter();
			if (this.phase === "listening" || this.phase === "starting") this.phase = "idle";
			this.emit();
		} else {
			if (this.phase === "idle" && this.tab.approvals.size === 0 && this.spokenIds.size === 0) {
				void this.armMic();
			} else {
				this.emit();
			}
		}
	}

	private async armMic(): Promise<void> {
		const tab = this.tab;
		if (!tab || this.phase === "off" || this.muted || tab.approvals.size > 0 || this.spokenIds.size > 0) return;
		this.clearRearm();
		this.clearSilence();
		if (this.listeningActive) return;
		this.draftBase = tab.draft;
		this.lastPartial = "";
		this.micLevel = 0;
		this.emitMeter();
		this.phase = "starting";
		this.note = "";
		this.listeningActive = true;
		this.emit();
		try {
			await bridge.voiceStart(store.voiceLanguage);
		} catch (e) {
			if (this.tab !== tab) return;
			this.listeningActive = false;
			const msg = String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
			store.flash(msg, "bad", 9000);
			this.stop();
		}
	}

	private disarmMicQuietly(): void {
		this.clearRearm();
		this.clearSilence();
		if (!this.listeningActive) return;
		this.listeningActive = false;
		this.micLevel = 0;
		this.emitMeter();
		void bridge.voiceStop(true).catch(() => {});
		if (this.phase === "listening" || this.phase === "starting") {
			this.phase = "idle";
			this.emit();
		}
	}

	private scheduleRearm(delayMs = REARM_DELAY_MS): void {
		this.clearRearm();
		if (!this.tab || this.phase === "off" || this.muted || this.errorPaused || this.activeTask !== undefined || this.tab.approvals.size > 0 || this.spokenIds.size > 0) return;
		this.rearmTimer = setTimeout(() => {
			this.rearmTimer = undefined;
			if (!this.tab || this.phase === "off" || this.muted || this.errorPaused || this.activeTask !== undefined || this.tab.approvals.size > 0 || this.spokenIds.size > 0) return;
			void this.armMic();
		}, delayMs);
	}

	private clearRearm(): void {
		if (this.rearmTimer) {
			clearTimeout(this.rearmTimer);
			this.rearmTimer = undefined;
		}
	}

	private clearSilence(): void {
		if (this.silenceTimer) {
			clearTimeout(this.silenceTimer);
			this.silenceTimer = undefined;
		}
	}

	private scheduleSilenceCommit(text: string): void {
		this.clearSilence();
		const delay = silenceDelayFor(text);
		this.silenceTimer = setTimeout(() => {
			this.silenceTimer = undefined;
			if (!this.tab || this.phase === "off" || !this.listeningActive || this.muted) return;
			// Gracefully finalize continuous recognizers (Android 13+ segmented, macOS/iOS/Windows/Linux) after adaptive silence.
			void bridge.voiceStop(false).catch(() => {});
		}, delay);
	}

	private combineDraft(said: string): string {
		const base = this.draftBase;
		return `${base}${base && !/\s$/.test(base) && said ? " " : ""}${said}`;
	}

	private handleVoiceEvent(ev: { type: string; text?: string; state?: string; error?: string; level?: number; bars?: number[] }): void {
		const tab = this.tab;
		if (!tab || this.phase === "off") return;
		if (ev.type === "ready") {
			if (!this.listeningActive) return;
			this.consecutiveErrors = 0;
			this.errorPaused = false;
			this.liveBars = this.hasLiveBars ? ZERO_BARS : null;
			this.micFloor = -1;
			this.micLevel = 0;
			this.micLevelAt = 0;
			this.voicePulseAt = 0;
			this.emitMeter();
			this.phase = "listening";
			this.note = "";
			this.emit();
			return;
		}
		if (ev.type === "bars") {
			if (!this.listeningActive || !Array.isArray(ev.bars) || ev.bars.length !== 24) return;
			this.hasLiveBars = true;
			this.liveBars = ev.bars;
			this.emitMeter();
			return;
		}
		if (ev.type === "level") {
			if (!this.listeningActive || typeof ev.level !== "number" || !Number.isFinite(ev.level)) return;
			const raw = Math.max(0, Math.min(1, ev.level));
			const now = Date.now();
			this.hasMicLevel = true;
			// Track an adaptive room noise floor so quiet rooms stay calm even when Android SODA
			// emits sparse (~640 ms) or hot RMS readings.
			if (this.micFloor < 0) {
				this.micFloor = Math.min(raw, 0.45);
			} else if (raw < this.micFloor) {
				this.micFloor = this.micFloor * 0.5 + raw * 0.5;
			} else if (now - this.voicePulseAt > 800) {
				this.micFloor = Math.min(0.7, this.micFloor * 0.94 + raw * 0.06);
			}
			const span = Math.max(0.22, 1 - this.micFloor);
			const above = Math.max(0, raw - this.micFloor - 0.06) / span;
			this.micLevel = Math.max(0, Math.min(1, above));
			this.micLevelAt = now;
			this.emitMeter();
			return;
		}
		if (ev.type === "model") {
			this.note = ev.state === "downloading" ? "downloading the speech model for this language (only once)" : "";
			this.emit();
			return;
		}
		if (ev.type === "partial") {
			if (!this.listeningActive) return;
			const said = (ev.text ?? "").trim();
			tab.draft = this.combineDraft(ev.text ?? "");
			tab.touchDraft();
			if (said && said !== this.lastPartial) {
				this.lastPartial = said;
				this.voicePulseAt = Date.now();
				this.voicePulseSeq++;
				this.emitMeter();
				this.scheduleSilenceCommit(said);
			}
			return;
		}
		if (ev.type === "done") {
			this.clearSilence();
			this.lastPartial = "";
			const wasListening = this.listeningActive;
			this.listeningActive = false;
			this.note = "";
			this.liveBars = null;
			this.micLevel = 0;
			this.micLevelAt = 0;
			this.micFloor = -1;
			this.voicePulseAt = 0;
			this.emitMeter();
			if (!wasListening) return;
			if (ev.error) {
				this.phase = "idle";
				if (++this.consecutiveErrors <= MAX_TRANSIENT_ERRORS && !this.muted && tab.approvals.size === 0 && this.spokenIds.size === 0 && this.activeTask === undefined) {
					this.emit();
					this.scheduleRearm(ERROR_REARM_DELAY_MS);
					return;
				}
				this.errorPaused = true;
				store.flash(ev.error, "bad", 9000);
				this.emit();
				return;
			}
			const spoken = (ev.text ?? "").trim();
			const combined = spoken ? this.combineDraft(spoken).trim() : "";
			if (!combined) {
				if (!tab.busy) this.emptyRearms++;
				this.phase = "idle";
				this.emit();
				if ((tab.busy || this.emptyRearms <= MAX_EMPTY_REARMS) && !this.muted && tab.approvals.size === 0 && this.spokenIds.size === 0) {
					this.scheduleRearm();
				}
				return;
			}
			// Explicit spoken exit command: close Voice Mode immediately without sending noise to the agent.
			if (!this.draftBase && isVoiceExitCommand(spoken)) {
				tab.draft = "";
				tab.touchDraft();
				this.stop();
				return;
			}
			// Guard: if an approval opened while speech was finishing, keep the text in draft instead of sending.
			if (tab.approvals.size > 0) {
				tab.draft = combined;
				tab.touchDraft();
				this.phase = "idle";
				this.emit();
				return;
			}
			this.emptyRearms = 0;
			this.draftBase = "";
			this.phase = "idle";
			this.emit();
			// Keep listening while the agent works (zero TTS echo yet) so the user can steer by voice anytime.
			if (!this.muted && tab.approvals.size === 0 && this.spokenIds.size === 0) {
				this.scheduleRearm();
			}
			void store.submit(tab, combined, "steer", false, true).catch((e) => {
				if (this.tab !== tab) return;
				store.flash(String(e instanceof Error ? e.message : e), "bad", 6000);
				this.phase = "idle";
				this.emit();
			});
		}
	}

	private handleDelta(tab: Tab, task: number, text: string): void {
		if (this.tab !== tab || this.phase === "off") return;
		if (this.activeTask !== task) {
			this.activeTask = task;
			this.replyLanguage = undefined;
			this.chunker.reset();
		}
		// Ensure microphone is disarmed before speaking so half-duplex STT never picks up TTS.
		if (this.listeningActive) this.disarmMicQuietly();
		const sentences = this.chunker.push(text);
		if (this.chunker.voiceStopRequested) this.exitAfterSpeech = true;
		this.enqueueSentences(sentences);
	}

	private handleMessageEnd(tab: Tab, task: number, stopReason?: string, voiceStop = false): void {
		if (this.tab !== tab || this.phase === "off") return;
		if (voiceStop) this.exitAfterSpeech = true;
		if (this.activeTask === task) {
			if (stopReason === "cancelled") {
				this.chunker.reset();
			} else {
				const remaining = this.chunker.flush();
				if (this.chunker.voiceStopRequested) this.exitAfterSpeech = true;
				this.enqueueSentences(remaining);
			}
			this.activeTask = undefined;
			this.replyLanguage = undefined;
		}
		// If nothing was queued to speak, settle (exit if requested, or re-arm listening).
		if (this.spokenIds.size === 0 && (this.exitAfterSpeech || stopReason !== "toolUse")) {
			this.afterTurnQuiet();
		}
	}

	private handleTabState(tab: Tab): void {
		if (this.tab !== tab || this.phase === "off") return;
		// Quietly keep the mic unarmed whenever a tool approval is open (zero intrusive pause state).
		if (tab.approvals.size > 0) {
			if (this.listeningActive) this.disarmMicQuietly();
			else if (this.phase !== "speaking" && this.phase !== "idle") {
				this.phase = "idle";
				this.emit();
			} else {
				this.emit();
			}
			return;
		}
		// If the owner cleared or manually submitted the composer draft while listening, drop stale draftBase.
		if (this.listeningActive && !tab.draft && this.draftBase && !this.lastPartial) {
			this.draftBase = "";
		}
		// Approval cleared or idle without TTS playing: resume listening naturally.
		if (this.spokenIds.size === 0 && this.activeTask === undefined && !this.listeningActive && !this.muted && !this.errorPaused && this.phase === "idle") {
			this.scheduleRearm();
		} else {
			this.emit();
		}
	}

	private enqueueSentences(sentences: string[]): void {
		if (!sentences.length || !this.tab || this.phase === "off") return;
		const gen = this.speechGen;
		for (const sentence of sentences) {
			if (!this.replyLanguage) {
				this.replyLanguage = detectSpeechLanguage(sentence);
			}
			const lang = this.replyLanguage ?? store.voiceLanguage;
			const id = `v${gen}-${++this.uttSeq}`;
			this.spokenIds.add(id);
			if (this.phase !== "speaking") {
				this.phase = "speaking";
				this.emit();
			}
			void bridge.speak(sentence, { id, ...(lang ? { language: lang } : {}) }).catch((e) => {
				if (this.speechGen !== gen) return;
				this.spokenIds.delete(id);
				store.flash(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "bad", 9000);
				if (this.spokenIds.size === 0) this.afterTurnQuiet();
			});
		}
	}

	private handleSpeechEvent(ev: { type: string; id?: string; error?: string; bars?: number[] }): void {
		if (!this.tab || this.phase === "off") return;
		if (ev.type === "start") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			this.liveBars = this.hasLiveBars ? ZERO_BARS : null;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			if (this.phase !== "speaking") {
				this.phase = "speaking";
				this.emit();
			}
			return;
		}
		if (ev.type === "bars") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			if (!Array.isArray(ev.bars) || ev.bars.length !== 24) return;
			this.hasLiveBars = true;
			this.liveBars = ev.bars;
			this.emitMeter();
			return;
		}
		if (ev.type === "pulse") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			this.hasSpeechPulse = true;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			return;
		}
		if (ev.type === "done") {
			if (ev.id) {
				if (!this.spokenIds.delete(ev.id)) return;
			} else {
				this.spokenIds.clear();
			}
			if (ev.error) store.flash(ev.error, "bad", 7000);
			if (this.spokenIds.size === 0) {
				this.liveBars = null;
				this.emitMeter();
				this.afterTurnQuiet();
			}
		}
	}

	private afterTurnQuiet(): void {
		const tab = this.tab;
		if (!tab || this.phase === "off") return;
		if (this.exitAfterSpeech) {
			this.stop();
			return;
		}
		if (tab.approvals.size > 0 || this.muted) {
			this.phase = "idle";
			this.emit();
			return;
		}
		this.phase = "idle";
		this.emit();
		this.scheduleRearm();
	}

	private resetMeter(): void {
		this.liveBars = null;
		this.micLevel = 0;
		this.micLevelAt = 0;
		this.micFloor = -1;
		this.voicePulseAt = 0;
		this.speechPulseAt = 0;
		this.speechPulseSeq = 0;
		this.emitMeter();
	}

	private emitMeter(): void {
		this.cachedMeter = {
			liveBars: this.liveBars,
			micLevel: this.micLevel,
			micLevelAt: this.micLevelAt,
			hasMicLevel: this.hasMicLevel,
			voicePulseAt: this.voicePulseAt,
			voicePulseSeq: this.voicePulseSeq,
			speechPulseAt: this.speechPulseAt,
			speechPulseSeq: this.speechPulseSeq,
			hasSpeechPulse: this.hasSpeechPulse,
		};
		for (const fn of this.meterListeners) fn();
	}

	private emit(): void {
		this.cachedSnapshot = {
			tab: this.tab,
			phase: this.phase,
			muted: this.muted,
			errorPaused: this.errorPaused,
			note: this.note,
			waitingApproval: Boolean(this.tab && this.tab.approvals.size > 0),
		};
		for (const fn of this.listeners) fn();
	}
}

export const voiceMode = new VoiceModeController();
