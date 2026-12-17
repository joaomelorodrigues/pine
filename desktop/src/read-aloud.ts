// Read Aloud controller: per-conversation continuous TTS + one-shot message bubble playback.
//
// Strict separation from Dictation (`Composer.tsx`):
// - Dictation (`Mic`) handles speech-to-text into the composer draft and NEVER auto-sends.
// - Read Aloud (`Mouth` / `MouthOff`) is output-only on-device TTS (`bridge.speak`):
//   1. Continuous mode (`ConvHead`): exclusive to one conversation per device (and across open
//      Desktop windows via `bridge.speechClaim` / `bridge.onSpeechClaimed`). Streams live assistant
//      `delta` replies via `SpeechChunker`, speaks incoming remote user/peer messages with a short
//      localized speaker prefix (skipping locally sent echoes via a 15 s TTL filter), speaks
//      structured `Question` cards, and alerts on blocking `Approval` cards.
//   2. One-shot bubble playback (`AnswerActions` / `OwnerActions`): speaks any single message
//      immediately without changing `continuousTab`.
//   3. Pressing `Mic` calls `interrupt()` to silence active TTS without disarming continuous mode;
//      sending a message lets the current utterance keep playing and hands off seamlessly once the
//      next continuous reply's first sentence is ready.
//   4. On Android/iOS, `bridge.speechSession` keeps background/lock-screen audio active and honors
//      lock-screen `remoteStop`.
import type { Approval, AskedQuestion } from "./api.ts";
import { bridge, type SpeechEvent } from "./bridge.ts";
import { store, type Tab } from "./model.ts";
import {
	approvalAlertSpeech,
	detectSpeechLanguage,
	downsampleBars,
	formatQuestionsSpeech,
	formatRemoteMessageSpeech,
	prepareBubbleSpeech,
	SpeechChunker,
} from "./voice-speech.ts";

export type ReadAloudSpeakingSource = "none" | "continuous" | "bubble";
export type ReadAloudSpeakingPhase = "none" | "loading" | "playing";

export interface ReadAloudSnapshot {
	continuousTab?: Tab;
	speakingSource: ReadAloudSpeakingSource;
	speakingPhase: ReadAloudSpeakingPhase;
	speakingBubbleId?: string;
	speaking: boolean;
	/** Task id of the assistant answer currently being spoken by continuous Read Aloud (when applicable). */
	continuousTask?: number;
	/** Normalized text of the message currently being spoken by continuous Read Aloud (remote user / peer reply). */
	continuousText?: string;
}

interface ContinuousTarget {
	task?: number;
	text?: string;
}

export function isBubbleReadGlobally(snap: ReadAloudSnapshot, tab: Tab, opts: { task?: number; text?: string }): boolean {
	if (snap.speakingSource !== "continuous" || snap.continuousTab !== tab) return false;
	if (opts.task !== undefined && opts.task > 0 && snap.continuousTask === opts.task) return true;
	if (opts.text && snap.continuousText && normalizeEcho(opts.text) === snap.continuousText) return true;
	return false;
}

export interface ReadAloudMeterSnapshot {
	/** Live 5-bar downsampled FFT levels (0..255 each) when provided natively, else null. */
	bars: readonly number[] | null;
	/** Timestamp (ms) of the latest real TTS word/range pulse (iOS fallback without FFT playback). */
	speechPulseAt: number;
	/** Monotonic counter incremented on each TTS word/range pulse. */
	speechPulseSeq: number;
	/** True once the active platform's native TTS engine has emitted real word pulses. */
	hasSpeechPulse: boolean;
}

const READ_ALOUD_PLATFORMS = ["darwin", "win32", "linux", "android", "ios"];
const REAL_BAR_PLATFORMS = new Set(["darwin", "android"]);
const LOCAL_SEND_TTL_MS = 15_000;
const ZERO_BARS: readonly number[] = Object.freeze([0, 0, 0, 0, 0]);

export function supportsReadAloud(platform: string): boolean {
	return READ_ALOUD_PLATFORMS.includes(platform);
}

function normalizeEcho(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function defaultUiLanguage(): string | undefined {
	return typeof navigator !== "undefined" && typeof navigator.language === "string" && navigator.language
		? navigator.language
		: undefined;
}

function formatBridgeError(e: unknown): string {
	return String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

class ReadAloudController {
	private continuousTab?: Tab;
	private speakingSource: ReadAloudSpeakingSource = "none";
	private speakingPhase: ReadAloudSpeakingPhase = "none";
	private speakingBubbleId?: string;
	private playingId?: string;
	/** Replacement utterance currently synthesizing while an older utterance finishes playing; loading UI wins until it starts. */
	private pendingHandoffId?: string;
	private flushNextContinuous = false;
	private listeners = new Set<() => void>();
	private meterListeners = new Set<() => void>();
	private offSpeech?: () => void;
	private offClaimed?: () => void;
	private chunker = new SpeechChunker();
	private activeTask?: number;
	private activeText?: string;
	private interruptedTask?: number;
	private replyLanguage?: string;
	private lastLanguage?: string;
	private spokenIds = new Set<string>();
	private uttTargets = new Map<string, ContinuousTarget>();
	private uttSource = new Map<string, "continuous" | "bubble">();
	private continuousTarget?: ContinuousTarget;
	private uttSeq = 0;
	private speechGen = 0;
	private localSends = new Map<string, Array<{ text: string; at: number }>>();
	private sessionActive = false;
	private sessionTitle = "";
	private sessionSubtitle = "";
	private liveBars: readonly number[] | null = null;
	private hasLiveBars = false;
	private speechPulseAt = 0;
	private speechPulseSeq = 0;
	private hasSpeechPulse = false;
	private cachedSnapshot: ReadAloudSnapshot = {
		continuousTab: undefined,
		speakingSource: "none",
		speakingPhase: "none",
		speakingBubbleId: undefined,
		speaking: false,
	};
	private cachedMeter: ReadAloudMeterSnapshot = {
		bars: null,
		speechPulseAt: 0,
		speechPulseSeq: 0,
		hasSpeechPulse: false,
	};

	constructor() {
		store.readAloudHooks = {
			onDelta: (tab, task, text) => this.handleDelta(tab, task, text),
			onMessageEnd: (tab, task, stopReason) => this.handleMessageEnd(tab, task, stopReason),
			onLocalSend: (tab, text) => this.markLocalSend(tab, text),
			onRemoteUserMessage: (tab, text, sender) => this.handleRemoteUserMessage(tab, text, sender),
			onQuestions: (tab, task, asked) => this.handleQuestions(tab, task, asked),
			onApproval: (tab, req) => this.handleApproval(tab, req),
			onTabClosed: (tab) => this.handleTabClosed(tab),
		};
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	snapshot(): ReadAloudSnapshot {
		return this.cachedSnapshot;
	}

	/** High-frequency meter subscription (~10 Hz) isolated so only active inline bars re-render. */
	subscribeMeter(fn: () => void): () => void {
		this.meterListeners.add(fn);
		return () => this.meterListeners.delete(fn);
	}

	meterSnapshot(): ReadAloudMeterSnapshot {
		return this.cachedMeter;
	}

	/** Toggle continuous Read Aloud ON/OFF for a conversation tab (exclusive across tabs & windows). */
	toggleContinuous(tab: Tab): void {
		if (this.continuousTab === tab) {
			this.stopContinuous();
			return;
		}
		if (!supportsReadAloud(store.platform)) {
			store.flash("Read aloud needs the Pine app on macOS, Windows, Linux, Android or iOS, which run speech on the device itself.");
			return;
		}
		// Claim exclusivity across Electron windows before starting or switching playback.
		this.claimAcrossWindows();
		this.clearPlayback(true);
		this.continuousTab = tab;
		this.lastLanguage = undefined;
		this.ensureListeners();
		this.syncSession();
		this.emit();
	}

	/** Turn continuous Read Aloud OFF (and stop continuous playback if active). */
	stopContinuous(): void {
		if (!this.continuousTab) return;
		this.continuousTab = undefined;
		this.lastLanguage = undefined;
		this.chunker.reset();
		this.activeTask = undefined;
		this.interruptedTask = undefined;
		this.replyLanguage = undefined;
		const hasContinuousPlayback =
			this.speakingSource === "continuous" || [...this.uttSource.values()].includes("continuous");
		if (hasContinuousPlayback) {
			this.clearPlayback(true);
		}
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	/** Play or stop a single message bubble without altering continuous Read Aloud state. */
	toggleBubble(tab: Tab, bubbleId: string, text: string): void {
		if (this.speakingSource === "bubble" && this.speakingBubbleId === bubbleId) {
			this.clearPlayback(true);
			this.syncSession();
			this.maybeDetachListeners();
			this.emit();
			return;
		}
		if (!supportsReadAloud(store.platform)) {
			store.flash("Read aloud needs the Pine app on macOS, Windows, Linux, Android or iOS, which run speech on the device itself.");
			return;
		}
		const chunks = prepareBubbleSpeech(text);
		if (!chunks.length) {
			store.flash("Nothing to read aloud in this message.", "muted", 3000);
			return;
		}
		// Suppress any in-flight streamed continuous reply while this bubble plays.
		if (this.activeTask !== undefined) this.interruptedTask = this.activeTask;
		this.activeTask = undefined;
		this.replyLanguage = undefined;
		this.chunker.reset();

		// Claim exclusive audio across Electron windows BEFORE calling bridge.speak.
		this.claimAcrossWindows();
		// Explicitly stop any active audio immediately when the user clicks a new bubble,
		// so the clicked bubble switches straight into its loading spinner.
		this.clearPlayback(true);
		this.speakingSource = "bubble";
		this.speakingPhase = "loading";
		this.speakingBubbleId = bubbleId;
		this.ensureListeners();

		const lang = detectSpeechLanguage(chunks.join(" ")) ?? store.voiceLanguage;
		const gen = this.speechGen;
		for (let i = 0; i < chunks.length; i++) {
			const id = `b${gen}-${++this.uttSeq}`;
			this.spokenIds.add(id);
			this.uttSource.set(id, "bubble");
			void bridge
				.speak(chunks[i], {
					id,
					...(lang ? { language: lang } : {}),
					...(i === 0 ? { flush: true } : {}),
				})
				.catch((e) => this.handleSpeakError(gen, id, e));
		}
		this.syncSession(tab);
		this.emit();
	}

	/** Immediately silence active TTS playback (e.g. on Mic press or Send) without disarming continuous mode. */
	interrupt(): void {
		const hadPlayback = this.speakingSource !== "none" || this.spokenIds.size > 0 || this.activeTask !== undefined;
		if (!hadPlayback) return;
		if (this.activeTask !== undefined) this.interruptedTask = this.activeTask;
		this.clearPlayback(true);
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private claimAcrossWindows(): void {
		if (typeof bridge?.speechClaim === "function") {
			void bridge.speechClaim().catch(() => {});
		}
	}

	private clearPlayback(stopNative: boolean): void {
		this.speechGen++;
		this.spokenIds.clear();
		this.uttTargets.clear();
		this.uttSource.clear();
		this.continuousTarget = undefined;
		this.playingId = undefined;
		this.pendingHandoffId = undefined;
		this.flushNextContinuous = false;
		this.chunker.reset();
		this.activeTask = undefined;
		this.activeText = undefined;
		this.replyLanguage = undefined;
		this.speakingSource = "none";
		this.speakingPhase = "none";
		this.speakingBubbleId = undefined;
		this.resetMeter();
		if (stopNative && typeof bridge?.speakStop === "function") {
			void bridge.speakStop().catch(() => {});
		}
	}

	private ensureListeners(): void {
		if (!this.offSpeech && typeof bridge?.onSpeech === "function") {
			this.offSpeech = bridge.onSpeech((ev: SpeechEvent) => this.handleSpeechEvent(ev));
		}
		if (!this.offClaimed && typeof bridge?.onSpeechClaimed === "function") {
			this.offClaimed = bridge.onSpeechClaimed(() => this.handleExternalClaim());
		}
	}

	private maybeDetachListeners(): void {
		if (this.continuousTab || this.speakingSource !== "none") return;
		this.offSpeech?.();
		this.offSpeech = undefined;
		this.offClaimed?.();
		this.offClaimed = undefined;
	}

	private handleExternalClaim(): void {
		if (!this.continuousTab && this.speakingSource === "none" && this.spokenIds.size === 0) return;
		this.continuousTab = undefined;
		this.lastLanguage = undefined;
		this.interruptedTask = undefined;
		this.clearPlayback(false);
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private handleTabClosed(tab: Tab): void {
		this.localSends.delete(tab.key);
		if (this.continuousTab === tab) {
			this.stopContinuous();
		}
	}

	private markLocalSend(tab: Tab, text: string): void {
		const norm = normalizeEcho(text);
		if (!norm) return;
		const now = Date.now();
		const list = (this.localSends.get(tab.key) ?? []).filter((e) => now - e.at < LOCAL_SEND_TTL_MS);
		list.push({ text: norm, at: now });
		this.localSends.set(tab.key, list);
	}

	private consumeLocalSend(tab: Tab, text: string): boolean {
		const norm = normalizeEcho(text);
		if (!norm) return false;
		const prev = this.localSends.get(tab.key);
		if (!prev?.length) return false;
		const now = Date.now();
		const fresh = prev.filter((e) => now - e.at < LOCAL_SEND_TTL_MS);
		const idx = fresh.findIndex((e) => e.text === norm);
		if (idx < 0) {
			if (fresh.length) this.localSends.set(tab.key, fresh);
			else this.localSends.delete(tab.key);
			return false;
		}
		fresh.splice(idx, 1);
		if (fresh.length) this.localSends.set(tab.key, fresh);
		else this.localSends.delete(tab.key);
		return true;
	}

	private handleDelta(tab: Tab, task: number, text: string): void {
		if (this.continuousTab !== tab || this.interruptedTask === task) return;
		if (this.activeTask !== task) {
			this.interruptedTask = undefined;
			this.activeTask = task;
			this.activeText = task > 0 ? undefined : "";
			this.replyLanguage = undefined;
			this.chunker.reset();
			// If an older reply or one-shot bubble is still speaking when a new reply starts,
			// keep it playing until the new reply's first sentence is ready, then hand off cleanly.
			if (this.speakingSource !== "none" && this.spokenIds.size > 0) {
				this.flushNextContinuous = true;
			}
		}
		if (task <= 0) this.activeText = (this.activeText ?? "") + text;
		const target: ContinuousTarget | undefined = task > 0 ? { task } : this.activeText ? { text: normalizeEcho(this.activeText) } : undefined;
		const sentences = this.chunker.push(text);
		this.enqueueContinuous(sentences, undefined, target);
	}

	private handleMessageEnd(tab: Tab, task: number, stopReason?: string): void {
		if (this.continuousTab !== tab) return;
		if (this.interruptedTask === task) {
			this.interruptedTask = undefined;
			return;
		}
		if (this.activeTask === task) {
			if (stopReason === "cancelled") {
				this.chunker.reset();
			} else {
				const target: ContinuousTarget | undefined = task > 0 ? { task } : this.activeText ? { text: normalizeEcho(this.activeText) } : undefined;
				const remaining = this.chunker.flush();
				this.enqueueContinuous(remaining, undefined, target);
			}
			this.activeTask = undefined;
			this.activeText = undefined;
			this.replyLanguage = undefined;
		}
	}

	private handleRemoteUserMessage(tab: Tab, text: string, sender?: string): void {
		if (this.continuousTab !== tab) return;
		if (!sender && this.consumeLocalSend(tab, text)) return;
		const detected = detectSpeechLanguage(text);
		if (detected) this.lastLanguage = detected;
		const lang = store.voiceLanguage ?? detected ?? this.lastLanguage ?? defaultUiLanguage();
		const formatted = formatRemoteMessageSpeech(text, sender, lang);
		if (!formatted) return;
		this.enqueueContinuous(prepareBubbleSpeech(formatted), lang, { text: normalizeEcho(text) });
	}

	private handleQuestions(tab: Tab, _task: number, asked: AskedQuestion[]): void {
		if (this.continuousTab !== tab) return;
		const spoken = formatQuestionsSpeech(asked);
		if (!spoken) return;
		const detected = detectSpeechLanguage(spoken);
		if (detected) this.lastLanguage = detected;
		const lang = detected ?? store.voiceLanguage ?? this.lastLanguage;
		this.enqueueContinuous(prepareBubbleSpeech(spoken), lang);
	}

	private handleApproval(tab: Tab, _req: Approval): void {
		if (this.continuousTab !== tab) return;
		const lang = store.voiceLanguage ?? this.lastLanguage ?? defaultUiLanguage();
		this.enqueueContinuous([approvalAlertSpeech(lang)], lang);
	}

	private enqueueContinuous(sentences: string[], explicitLang?: string, target?: ContinuousTarget): void {
		if (!sentences.length || !this.continuousTab) return;
		const gen = this.speechGen;
		for (const sentence of sentences) {
			if (!explicitLang && !this.replyLanguage) {
				const detected = detectSpeechLanguage(sentence);
				if (detected) {
					this.replyLanguage = detected;
					this.lastLanguage = detected;
				}
			}
			const lang = explicitLang ?? this.replyLanguage ?? store.voiceLanguage;
			const flush = this.flushNextContinuous || (this.speakingSource === "bubble" && this.spokenIds.size > 0);
			if (flush) {
				this.flushNextContinuous = false;
				// Drop unstarted queued utterances from the superseded reply or bubble; keep only the currently playing id so its bars continue until handoff.
				for (const oldId of [...this.spokenIds]) {
					if (oldId !== this.playingId) {
						this.spokenIds.delete(oldId);
						this.uttTargets.delete(oldId);
						this.uttSource.delete(oldId);
					}
				}
			}
			const id = `c${gen}-${++this.uttSeq}`;
			this.spokenIds.add(id);
			this.uttSource.set(id, "continuous");
			if (target) this.uttTargets.set(id, target);
			// When replacing an actively playing utterance (continuous or bubble), loading UI immediately
			// wins over the outgoing audio's histogram until the new utterance actually starts playing.
			const replacingActive = flush && this.playingId !== undefined && this.spokenIds.has(this.playingId);
			if (replacingActive) this.pendingHandoffId = id;
			let changed = false;
			if (this.speakingSource !== "continuous") {
				this.speakingSource = "continuous";
				this.speakingBubbleId = undefined;
				this.continuousTarget = target;
				this.resetMeter();
				this.syncSession();
				changed = true;
			} else if (replacingActive && (target?.task !== this.continuousTarget?.task || target?.text !== this.continuousTarget?.text)) {
				this.continuousTarget = target;
				changed = true;
			}
			if (this.speakingPhase !== "loading" && (replacingActive || !this.playingId)) {
				this.speakingPhase = "loading";
				changed = true;
			}
			if (changed) this.emit();
			void bridge
				.speak(sentence, { id, ...(lang ? { language: lang } : {}), ...(flush ? { flush: true } : {}) })
				.catch((e) => this.handleSpeakError(gen, id, e));
		}
	}

	private handleSpeakError(gen: number, id: string, e: unknown): void {
		if (this.speechGen !== gen) return;
		this.spokenIds.delete(id);
		this.uttTargets.delete(id);
		this.uttSource.delete(id);
		if (this.pendingHandoffId === id) {
			this.pendingHandoffId = undefined;
			if (this.playingId && this.spokenIds.has(this.playingId) && this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				this.emit();
			}
		}
		store.flash(formatBridgeError(e), "bad", 9000);
		if (this.spokenIds.size === 0) {
			this.finishPlayback();
		}
	}

	private handleSpeechEvent(ev: SpeechEvent): void {
		if (ev.type === "remoteStop") {
			this.continuousTab = undefined;
			this.lastLanguage = undefined;
			this.interruptedTask = undefined;
			this.clearPlayback(true);
			this.syncSession();
			this.maybeDetachListeners();
			this.emit();
			return;
		}
		if (this.speakingSource === "none") return;
		if (ev.type === "start") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			this.playingId = ev.id;
			if (this.pendingHandoffId && (!ev.id || ev.id === this.pendingHandoffId)) {
				this.pendingHandoffId = undefined;
			}
			let changed = false;
			const nextSource = ev.id ? this.uttSource.get(ev.id) : undefined;
			if (nextSource && nextSource !== this.speakingSource) {
				this.speakingSource = nextSource;
				if (nextSource === "continuous") this.speakingBubbleId = undefined;
				changed = true;
			}
			if (!this.pendingHandoffId && this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				changed = true;
			}
			if (this.speakingSource === "continuous" && ev.id) {
				const nextTarget = this.uttTargets.get(ev.id);
				if (nextTarget?.task !== this.continuousTarget?.task || nextTarget?.text !== this.continuousTarget?.text) {
					this.continuousTarget = nextTarget;
					changed = true;
				}
			}
			if (changed) this.emit();
			if (this.pendingHandoffId) return;
			this.liveBars = this.hasLiveBars || REAL_BAR_PLATFORMS.has(store.platform) ? ZERO_BARS : null;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			return;
		}
		if (ev.type === "bars") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			// While a replacement utterance is loading, loading dots win over the outgoing utterance's bars.
			if (this.pendingHandoffId) {
				if (ev.id !== this.pendingHandoffId) return;
				this.pendingHandoffId = undefined;
			}
			if (this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				this.playingId = ev.id ?? this.playingId;
				this.emit();
			}
			if (!Array.isArray(ev.bars) || !ev.bars.length) return;
			this.hasLiveBars = true;
			this.liveBars = downsampleBars(ev.bars, 5);
			this.emitMeter();
			return;
		}
		if (ev.type === "pulse") {
			if (ev.id && !this.spokenIds.has(ev.id)) return;
			if (this.pendingHandoffId) {
				if (ev.id !== this.pendingHandoffId) return;
				this.pendingHandoffId = undefined;
			}
			if (this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				this.playingId = ev.id ?? this.playingId;
				this.emit();
			}
			this.hasSpeechPulse = true;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			return;
		}
		if (ev.type === "done" || ev.type === "error") {
			if (ev.id) {
				if (!this.spokenIds.delete(ev.id)) return;
				this.uttTargets.delete(ev.id);
				this.uttSource.delete(ev.id);
				if (this.playingId === ev.id) this.playingId = undefined;
				if (this.pendingHandoffId === ev.id) this.pendingHandoffId = undefined;
			} else {
				this.spokenIds.clear();
				this.uttTargets.clear();
				this.uttSource.clear();
				this.playingId = undefined;
				this.pendingHandoffId = undefined;
			}
			if (ev.error) store.flash(ev.error, "bad", 7000);
			if (this.spokenIds.size === 0) {
				this.finishPlayback();
			} else if (!this.playingId) {
				const nextId = this.spokenIds.values().next().value;
				const nextSource = nextId ? this.uttSource.get(nextId) : undefined;
				let changed = false;
				if (nextSource && nextSource !== this.speakingSource) {
					this.speakingSource = nextSource;
					if (nextSource === "continuous") {
						this.speakingBubbleId = undefined;
						this.continuousTarget = nextId ? this.uttTargets.get(nextId) : undefined;
					}
					changed = true;
				}
				if (this.speakingPhase !== "loading") {
					this.speakingPhase = "loading";
					changed = true;
				}
				if (changed) this.emit();
			} else if (!this.pendingHandoffId && this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				this.emit();
			}
		}
	}

	private finishPlayback(): void {
		this.speakingSource = "none";
		this.speakingPhase = "none";
		this.speakingBubbleId = undefined;
		this.playingId = undefined;
		this.pendingHandoffId = undefined;
		this.flushNextContinuous = false;
		this.continuousTarget = undefined;
		this.uttTargets.clear();
		this.uttSource.clear();
		this.resetMeter();
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private syncSession(bubbleTab?: Tab): void {
		if (typeof bridge?.speechSession !== "function") return;
		const active = Boolean(this.continuousTab) || this.speakingSource !== "none";
		const target = this.continuousTab ?? bubbleTab;
		const title = active && target ? store.titleOf(target.agent, target.session) : "";
		const subtitle = active && target ? target.agent : "";
		if (active === this.sessionActive && title === this.sessionTitle && subtitle === this.sessionSubtitle) return;
		this.sessionActive = active;
		this.sessionTitle = title;
		this.sessionSubtitle = subtitle;
		void bridge
			.speechSession(active ? { active: true, title, subtitle } : { active: false })
			.catch(() => {});
	}

	private resetMeter(): void {
		// Platforms with native PCM metering (macOS, Android) stay flat until real audio frames arrive
		// so the inline bars never show a synthetic sine animation.
		this.liveBars = REAL_BAR_PLATFORMS.has(store.platform) ? ZERO_BARS : null;
		this.speechPulseAt = 0;
		this.speechPulseSeq = 0;
		this.emitMeter();
	}

	private emitMeter(): void {
		this.cachedMeter = {
			bars: this.liveBars,
			speechPulseAt: this.speechPulseAt,
			speechPulseSeq: this.speechPulseSeq,
			hasSpeechPulse: this.hasSpeechPulse,
		};
		for (const fn of this.meterListeners) fn();
	}

	private emit(): void {
		this.cachedSnapshot = {
			continuousTab: this.continuousTab,
			speakingSource: this.speakingSource,
			speakingPhase: this.speakingPhase,
			speakingBubbleId: this.speakingBubbleId,
			speaking: this.speakingSource !== "none",
			continuousTask: this.continuousTarget?.task,
			continuousText: this.continuousTarget?.text,
		};
		for (const fn of this.listeners) fn();
	}
}

export const readAloud = new ReadAloudController();
