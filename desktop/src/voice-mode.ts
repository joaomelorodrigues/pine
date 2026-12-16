// Open-app Voice Mode controller (ADR 0010): hands-free conversational loop on a single active tab.
//
// Strict boundary with dictation (`Composer.tsx`):
// - Dictation (`Mic`) stages text into the draft and NEVER auto-sends.
// - Voice Mode (`AudioLines`) is an explicit, visible opt-in session that auto-sends finalised
//   speech, streams assistant replies sentence-by-sentence into on-device TTS (`bridge.speak`),
//   and automatically re-arms listening when playback finishes.
// - While a tool approval card is open (`tab.approvals.size > 0`), the mic is quietly left unarmed
//   (flat idle `sound-bars`, no intrusive pause modal) and resumes naturally once resolved.
import { bridge } from "./bridge.ts";
import { store, type Tab } from "./model.ts";
import { detectSpeechLanguage, silenceDelayFor, SpeechChunker } from "./voice-speech.ts";

export type VoiceModePhase = "off" | "idle" | "starting" | "listening" | "thinking" | "speaking";

export interface VoiceModeSnapshot {
	tab?: Tab;
	phase: VoiceModePhase;
	muted: boolean;
	note: string;
	/** True when an approval is open and the mic is quietly held unarmed until resolved. */
	waitingApproval: boolean;
}

const VOICE_PLATFORMS = ["darwin", "win32", "linux", "android", "ios"];
const REARM_DELAY_MS = 350;
const MAX_EMPTY_REARMS = 6;

export function supportsVoiceMode(platform: string): boolean {
	return VOICE_PLATFORMS.includes(platform);
}

class VoiceModeController {
	private tab?: Tab;
	private phase: VoiceModePhase = "off";
	private muted = false;
	private note = "";
	private listeners = new Set<() => void>();
	private offVoice?: () => void;
	private offSpeech?: () => void;
	private offTab?: () => void;
	private rearmTimer?: ReturnType<typeof setTimeout>;
	private silenceTimer?: ReturnType<typeof setTimeout>;
	private lastPartial = "";
	private chunker = new SpeechChunker();
	private activeTask?: number;
	private replyLanguage?: string;
	private spokenIds = new Set<string>();
	private uttSeq = 0;
	private speechGen = 0;
	private emptyRearms = 0;
	private draftBase = "";
	private listeningActive = false;
	private onBeforeStart?: () => void;
	private cachedSnapshot: VoiceModeSnapshot = {
		tab: undefined,
		phase: "off",
		muted: false,
		note: "",
		waitingApproval: false,
	};

	constructor() {
		// Wire live streaming hooks from Store (model.ts).
		store.voiceHooks = {
			onDelta: (tab, task, text) => this.handleDelta(tab, task, text),
			onMessageEnd: (tab, task, stopReason) => this.handleMessageEnd(tab, task, stopReason),
			onTabClosed: (tab) => {
				if (this.tab === tab) this.stop();
			},
		};
	}

	/** Allow Composer dictation to release cleanly when Voice Mode starts (and vice versa). */
	registerDictationRelease(fn: () => void): void {
		this.onBeforeStart = fn;
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	snapshot(): VoiceModeSnapshot {
		return this.cachedSnapshot;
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
		if (this.phase !== "off") this.stop();
		this.onBeforeStart?.();

		this.tab = tab;
		this.phase = "idle";
		this.muted = false;
		this.note = "";
		this.emptyRearms = 0;
		this.lastPartial = "";
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.chunker.reset();
		this.spokenIds.clear();
		this.speechGen++;

		this.offVoice = bridge.onVoice((ev: { type: string; text?: string; state?: string; error?: string }) => this.handleVoiceEvent(ev));
		this.offSpeech = bridge.onSpeech((ev: { type: string; id?: string; error?: string }) => this.handleSpeechEvent(ev));
		this.offTab = tab.subscribe(() => this.handleTabState(tab));

		if (tab.approvals.size > 0) {
			this.emit();
			return;
		}
		if (tab.busy) {
			this.phase = "thinking";
			this.emit();
			return;
		}
		await this.armMic();
	}

	stop(): void {
		if (this.phase === "off" && !this.tab) return;
		this.clearRearm();
		this.clearSilence();
		this.speechGen++;
		this.spokenIds.clear();
		this.chunker.reset();
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.tab = undefined;
		this.phase = "off";
		this.muted = false;
		this.note = "";
		this.emptyRearms = 0;
		this.lastPartial = "";
		const wasListening = this.listeningActive;
		this.listeningActive = false;
		this.offVoice?.();
		this.offVoice = undefined;
		this.offSpeech?.();
		this.offSpeech = undefined;
		this.offTab?.();
		this.offTab = undefined;
		if (wasListening) void bridge.voiceStop(true).catch(() => {});
		void bridge.speakStop().catch(() => {});
		this.emit();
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
		void bridge.speakStop().catch(() => {});
		this.muted = false;
		if (this.tab.approvals.size > 0) {
			this.phase = "idle";
			this.emit();
			return;
		}
		void this.armMic();
	}

	/** Toggle manual mic mute without exiting Voice Mode. */
	toggleMute(): void {
		if (!this.tab || this.phase === "off") return;
		this.muted = !this.muted;
		if (this.muted) {
			this.clearRearm();
			this.clearSilence();
			if (this.listeningActive) {
				this.listeningActive = false;
				void bridge.voiceStop(true).catch(() => {});
			}
			if (this.phase === "listening" || this.phase === "starting") this.phase = "idle";
			this.emit();
		} else {
			if (this.phase === "idle" && this.tab.approvals.size === 0 && !this.tab.busy && this.spokenIds.size === 0) {
				void this.armMic();
			} else {
				this.emit();
			}
		}
	}

	private async armMic(): Promise<void> {
		const tab = this.tab;
		if (!tab || this.phase === "off" || this.muted || tab.approvals.size > 0) return;
		this.clearRearm();
		this.clearSilence();
		if (this.listeningActive) return;
		this.draftBase = tab.draft;
		this.lastPartial = "";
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
		void bridge.voiceStop(true).catch(() => {});
		if (this.phase === "listening" || this.phase === "starting") {
			this.phase = "idle";
			this.emit();
		}
	}

	private scheduleRearm(): void {
		this.clearRearm();
		if (!this.tab || this.phase === "off" || this.muted || this.tab.approvals.size > 0 || this.tab.busy || this.spokenIds.size > 0) return;
		this.rearmTimer = setTimeout(() => {
			this.rearmTimer = undefined;
			if (!this.tab || this.phase === "off" || this.muted || this.tab.approvals.size > 0 || this.tab.busy || this.spokenIds.size > 0) return;
			void this.armMic();
		}, REARM_DELAY_MS);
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

	private handleVoiceEvent(ev: { type: string; text?: string; state?: string; error?: string }): void {
		const tab = this.tab;
		if (!tab || this.phase === "off") return;
		if (ev.type === "ready") {
			if (!this.listeningActive) return;
			this.phase = "listening";
			this.note = "";
			this.emit();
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
			if (!wasListening) return;
			if (ev.error) {
				store.flash(ev.error, "bad", 9000);
				this.phase = "idle";
				this.emit();
				return;
			}
			const spoken = (ev.text ?? "").trim();
			const combined = spoken ? this.combineDraft(spoken).trim() : "";
			if (!combined) {
				this.emptyRearms++;
				this.phase = "idle";
				this.emit();
				if (this.emptyRearms <= MAX_EMPTY_REARMS && !this.muted && tab.approvals.size === 0 && !tab.busy) {
					this.scheduleRearm();
				}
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
			this.phase = "thinking";
			this.emit();
			void store.submit(tab, combined, "steer").catch((e) => {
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
		this.enqueueSentences(sentences);
	}

	private handleMessageEnd(tab: Tab, task: number, stopReason?: string): void {
		if (this.tab !== tab || this.phase === "off") return;
		if (this.activeTask === task) {
			if (stopReason === "cancelled") {
				this.chunker.reset();
			} else {
				const remaining = this.chunker.flush();
				this.enqueueSentences(remaining);
			}
			this.activeTask = undefined;
			this.replyLanguage = undefined;
		}
		// If nothing was queued to speak and the turn isn't continuing into tools, re-arm listening.
		if (this.spokenIds.size === 0 && stopReason !== "toolUse" && !tab.busy) {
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
		// Manual submit in the composer while listening: disarm mic and wait for reply to speak.
		if (tab.busy && this.listeningActive) {
			this.disarmMicQuietly();
			this.phase = "thinking";
			this.emit();
			return;
		}
		// Approval cleared and turn finished: resume listening naturally.
		if (!tab.busy && this.spokenIds.size === 0 && !this.listeningActive && !this.muted && (this.phase === "idle" || this.phase === "thinking")) {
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

	private handleSpeechEvent(ev: { type: string; id?: string; error?: string }): void {
		if (!this.tab || this.phase === "off") return;
		if (ev.type === "start") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			if (this.phase !== "speaking") {
				this.phase = "speaking";
				this.emit();
			}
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
				this.afterTurnQuiet();
			}
		}
	}

	private afterTurnQuiet(): void {
		const tab = this.tab;
		if (!tab || this.phase === "off") return;
		if (tab.approvals.size > 0 || this.muted) {
			this.phase = "idle";
			this.emit();
			return;
		}
		if (tab.busy) {
			this.phase = "thinking";
			this.emit();
			return;
		}
		this.phase = "idle";
		this.emit();
		this.scheduleRearm();
	}

	private emit(): void {
		this.cachedSnapshot = {
			tab: this.tab,
			phase: this.phase,
			muted: this.muted,
			note: this.note,
			waitingApproval: Boolean(this.tab && this.tab.approvals.size > 0),
		};
		for (const fn of this.listeners) fn();
	}
}

export const voiceMode = new VoiceModeController();
