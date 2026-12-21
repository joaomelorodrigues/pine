// Read Aloud controller: per-conversation continuous TTS + one-shot message bubble playback.
//
// Strict separation from Dictation (`Composer.tsx`):
// - Dictation (`Mic`) handles speech-to-text into the composer draft and NEVER auto-sends.
// - Read Aloud (`Volume2`) is output-only on-device TTS (`bridge.speak`):
//   1. Continuous mode (`Composer`, beside `Mic`): exclusive to one conversation per device (and across open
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
import type { AskedQuestion } from "./api.ts";
import { bridge, type RemoteSpeechOwner, type SpeechEvent, type VoiceModelsState } from "./bridge.ts";
import { INLINE_BAR_COUNT, ZERO_INLINE_BARS } from "@/components/inline-meter";
import { store, type Tab } from "./model.ts";
import { errText } from "./text.ts";
import {
	approvalAlertSpeech,
	detectSpeechLanguage,
	downsampleBars,
	formatQuestionsSpeech,
	formatRemoteMessageSpeech,
	needsNeuralTextNormalization,
	normalizeForNeuralTts,
	prepareBubbleSpeech,
	SpeechChunker,
} from "./voice-speech.ts";

type ReadAloudSpeakingSource = "none" | "continuous" | "bubble";
type ReadAloudSpeakingPhase = "none" | "loading" | "playing";

interface ContinuousTarget {
	task?: number;
	text?: string;
}

interface UttEntry {
	source: "continuous" | "bubble";
	target?: ContinuousTarget;
}

export interface ReadAloudSnapshot {
	continuousTab?: Tab;
	/** Continuous Read Aloud state held by another desktop window, when this window does not hold it. */
	remoteOwner?: RemoteSpeechOwner;
	speakingSource: ReadAloudSpeakingSource;
	speakingPhase: ReadAloudSpeakingPhase;
	speakingBubbleId?: string;
	/** Task id of the assistant answer currently being spoken by continuous Read Aloud (when applicable). */
	continuousTask?: number;
	/** Normalized text of the message currently being spoken by continuous Read Aloud (remote user / peer reply). */
	continuousText?: string;
}

interface ReadAloudMeterSnapshot {
	/** Live 5-bar downsampled FFT levels (0..255 each) when provided natively, else null. */
	bars: readonly number[] | null;
	/** Timestamp (ms) of the latest real TTS word/range pulse (iOS fallback without FFT playback). */
	speechPulseAt: number;
	/** Monotonic counter incremented on each TTS word/range pulse. */
	speechPulseSeq: number;
	/** True once the active platform's native TTS engine has emitted real word pulses. */
	hasSpeechPulse: boolean;
}

const SPEECH_PLATFORMS = ["darwin", "win32", "linux", "android", "ios"];
const REAL_BAR_PLATFORMS = new Set(["darwin", "android"]);
const LOCAL_SEND_TTL_MS = 15_000;

/** Platforms that provide on-device dictation and speech synthesis (all Pine native apps, not the web client). */
export function supportsSpeech(platform: string): boolean {
	return SPEECH_PLATFORMS.includes(platform);
}

export function isBubbleReadGlobally(snap: ReadAloudSnapshot, tab: Tab, opts: { task?: number; text?: string }): boolean {
	if (snap.speakingSource !== "continuous" || snap.continuousTab !== tab) return false;
	if (opts.task !== undefined && opts.task > 0 && snap.continuousTask === opts.task) return true;
	if (opts.text && snap.continuousText && normalizeEcho(opts.text) === snap.continuousText) return true;
	return false;
}

function normalizeEcho(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function defaultUiLanguage(): string | undefined {
	return typeof navigator !== "undefined" && typeof navigator.language === "string" && navigator.language
		? navigator.language
		: undefined;
}

function sameTarget(a?: ContinuousTarget, b?: ContinuousTarget): boolean {
	return a?.task === b?.task && a?.text === b?.text;
}

class ReadAloudController {
	private continuousTab?: Tab;
	private remoteOwner?: RemoteSpeechOwner;
	private lastPublishedOwner = "";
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
	private offVoiceModels?: () => void;
	private voiceModels?: VoiceModelsState;
	private voiceModelsWatched = false;
	private chunker = new SpeechChunker();
	private activeTask?: number;
	private activeText?: string;
	private interruptedTask?: number;
	private replyLanguage?: string;
	private lastLanguage?: string;
	private utts = new Map<string, UttEntry>();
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
		remoteOwner: undefined,
		speakingSource: "none",
		speakingPhase: "none",
		speakingBubbleId: undefined,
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
			onQuestions: (tab, asked) => this.handleQuestions(tab, asked),
			onApproval: (tab) => this.handleApproval(tab),
			onTabClosed: (tab) => this.handleTabClosed(tab),
		};
		this.ensureVoiceModels();
		this.ensureCrossWindowListeners();
	}

	subscribe = (fn: () => void): (() => void) => {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	};

	snapshot = (): ReadAloudSnapshot => this.cachedSnapshot;

	/** High-frequency meter subscription (~10 Hz) isolated so only active inline bars re-render. */
	subscribeMeter = (fn: () => void): (() => void) => {
		this.meterListeners.add(fn);
		return () => this.meterListeners.delete(fn);
	};

	meterSnapshot = (): ReadAloudMeterSnapshot => this.cachedMeter;

	/** Toggle continuous Read Aloud ON/OFF for a conversation tab (exclusive across tabs & windows). */
	toggleContinuous(tab: Tab): void {
		if (this.continuousTab === tab) {
			this.stopContinuous();
			return;
		}
		if (!this.ensureSupported()) return;
		// Claim exclusivity across Electron windows before starting or switching playback.
		this.claimAcrossWindows();
		this.clearPlayback(true);
		this.continuousTab = tab;
		this.remoteOwner = undefined;
		this.lastLanguage = undefined;
		this.ensureListeners();
		this.syncSession();
		this.emit();
	}

	/** Jump to the conversation currently holding continuous Read Aloud (local tab or sibling Electron window). */
	focusContinuous(): void {
		if (this.continuousTab) {
			store.activate(this.continuousTab);
			return;
		}
		if (this.remoteOwner) {
			void Promise.resolve(bridge?.speechFocus?.()).catch(() => {});
		}
	}

	/** Stop and disarm continuous Read Aloud wherever it is active (local tab or sibling Electron window). */
	stopContinuousAny(): void {
		if (this.continuousTab) {
			this.stopContinuous();
			return;
		}
		if (this.remoteOwner) {
			this.remoteOwner = undefined;
			this.emit();
			void Promise.resolve(bridge?.speechStopRemote?.()).catch(() => {});
		}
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
		if (!this.ensureSupported()) return;
		const chunks = prepareBubbleSpeech(text);
		if (!chunks.length) {
			store.flash("Nothing to read aloud in this message.", "muted", 3000);
			return;
		}
		// Suppress any in-flight streamed continuous reply while this bubble plays.
		if (this.activeTask !== undefined) this.interruptedTask = this.activeTask;

		// Claim exclusive audio across Electron windows BEFORE calling bridge.speak.
		this.claimAcrossWindows();
		// Stop any active audio immediately so the clicked bubble switches straight into loading dots.
		this.clearPlayback(true);
		this.speakingSource = "bubble";
		this.speakingPhase = "loading";
		this.speakingBubbleId = bubbleId;
		this.ensureListeners();

		const lang = detectSpeechLanguage(chunks.join(" ")) ?? store.voiceLanguage;
		const gen = this.speechGen;
		let first = true;
		for (const chunk of chunks) {
			const spoken = this.prepareUtterance(chunk, lang);
			if (!spoken) continue;
			const id = `b${gen}-${++this.uttSeq}`;
			this.utts.set(id, { source: "bubble" });
			void bridge
				.speak(spoken, {
					id,
					...(lang ? { language: lang } : {}),
					...(first ? { flush: true } : {}),
				})
				.catch((e) => this.handleSpeakError(gen, id, e));
			first = false;
		}
		if (first) {
			this.finishPlayback();
			return;
		}
		this.syncSession(tab);
		this.emit();
	}

	/** Immediately silence active TTS playback (e.g. on Mic press) without disarming continuous mode. */
	interrupt(): void {
		if (this.speakingSource === "none" && this.utts.size === 0 && this.activeTask === undefined) return;
		if (this.activeTask !== undefined) this.interruptedTask = this.activeTask;
		this.clearPlayback(true);
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private ensureSupported(): boolean {
		if (supportsSpeech(store.platform)) return true;
		store.flash("Read aloud needs the Pine app on macOS, Windows, Linux, Android or iOS, which run speech on the device itself.");
		return false;
	}

	private stopContinuous(): void {
		if (!this.continuousTab) return;
		this.continuousTab = undefined;
		this.lastLanguage = undefined;
		this.interruptedTask = undefined;
		this.resetStream();
		let hasContinuous = this.speakingSource === "continuous";
		if (!hasContinuous) {
			for (const entry of this.utts.values()) {
				if (entry.source === "continuous") {
					hasContinuous = true;
					break;
				}
			}
		}
		if (hasContinuous) this.clearPlayback(true);
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private claimAcrossWindows(): void {
		void Promise.resolve(bridge?.speechClaim?.()).catch(() => {});
	}

	private resetStream(): void {
		this.chunker.reset();
		this.activeTask = undefined;
		this.activeText = undefined;
		this.replyLanguage = undefined;
	}

	private resetPlaybackState(): void {
		this.utts.clear();
		this.continuousTarget = undefined;
		this.playingId = undefined;
		this.pendingHandoffId = undefined;
		this.flushNextContinuous = false;
		this.speakingSource = "none";
		this.speakingPhase = "none";
		this.speakingBubbleId = undefined;
		this.resetMeter();
	}

	private clearPlayback(stopNative: boolean): void {
		this.speechGen++;
		this.resetStream();
		this.resetPlaybackState();
		if (stopNative) void Promise.resolve(bridge?.speakStop?.()).catch(() => {});
	}

	private finishPlayback(): void {
		this.resetPlaybackState();
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private disarmAll(stopNative: boolean): void {
		this.continuousTab = undefined;
		this.lastLanguage = undefined;
		this.interruptedTask = undefined;
		this.clearPlayback(stopNative);
		this.syncSession();
		this.maybeDetachListeners();
		this.emit();
	}

	private ensureCrossWindowListeners(): void {
		if (typeof bridge?.onSpeechOwner === "function") {
			bridge.onSpeechOwner((owner) => {
				const next = this.continuousTab ? undefined : (owner ?? undefined);
				if (sameRemoteOwner(this.remoteOwner, next)) return;
				this.remoteOwner = next;
				this.emit();
			});
		}
		if (typeof bridge?.onSpeechFocus === "function") {
			bridge.onSpeechFocus(() => {
				if (this.continuousTab) store.activate(this.continuousTab);
			});
		}
		if (typeof bridge?.speechOwner === "function") {
			void Promise.resolve(bridge.speechOwner())
				.then((owner) => {
					const valid = owner && typeof owner === "object" && "agent" in owner ? owner : undefined;
					const next = this.continuousTab ? undefined : valid;
					if (sameRemoteOwner(this.remoteOwner, next)) return;
					this.remoteOwner = next;
					this.emit();
				})
				.catch(() => {});
		}
	}

	private publishOwner(): void {
		if (typeof bridge?.speechState !== "function") return;
		const payload: RemoteSpeechOwner | null = this.continuousTab
			? {
					agent: this.continuousTab.agent,
					session: this.continuousTab.session,
					title: store.titleOf(this.continuousTab.agent, this.continuousTab.session),
					speaking: this.speakingSource === "continuous",
					...(this.speakingSource === "continuous" && this.speakingPhase === "loading" ? { loading: true } : {}),
				}
			: null;
		const key = payload ? JSON.stringify(payload) : "";
		if (key === this.lastPublishedOwner) return;
		this.lastPublishedOwner = key;
		void Promise.resolve(bridge.speechState(payload)).catch(() => {});
	}

	private ensureVoiceModels(): void {
		if (this.voiceModelsWatched) return;
		if (typeof bridge?.voiceModelsStatus !== "function") return;
		this.voiceModelsWatched = true;
		void Promise.resolve(bridge.voiceModelsStatus())
			.then((st) => {
				if (st && typeof st === "object" && "active" in st) this.voiceModels = st;
			})
			.catch(() => {});
		if (!this.offVoiceModels && typeof bridge?.onVoiceModels === "function") {
			this.offVoiceModels = bridge.onVoiceModels((st) => {
				this.voiceModels = st;
			});
		}
	}

	private prepareUtterance(text: string, lang?: string): string {
		if (!needsNeuralTextNormalization(this.voiceModels, lang)) return text;
		return normalizeForNeuralTts(text, lang ?? defaultUiLanguage());
	}

	private ensureListeners(): void {
		this.ensureVoiceModels();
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
		if (!this.continuousTab && this.speakingSource === "none" && this.utts.size === 0) return;
		this.disarmAll(false);
	}

	private handleTabClosed(tab: Tab): void {
		this.localSends.delete(tab.key);
		if (this.continuousTab === tab) this.stopContinuous();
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
		if (idx >= 0) fresh.splice(idx, 1);
		if (fresh.length) this.localSends.set(tab.key, fresh);
		else this.localSends.delete(tab.key);
		return idx >= 0;
	}

	private targetFor(task: number): ContinuousTarget | undefined {
		return task > 0 ? { task } : this.activeText ? { text: normalizeEcho(this.activeText) } : undefined;
	}

	private handleDelta(tab: Tab, task: number, text: string): void {
		if (this.continuousTab !== tab || this.interruptedTask === task) return;
		if (this.activeTask !== task) {
			this.interruptedTask = undefined;
			this.resetStream();
			this.activeTask = task;
			this.activeText = task > 0 ? undefined : "";
			// If an older reply or one-shot bubble is still speaking when a new reply starts,
			// keep it playing until the new reply's first sentence is ready, then hand off cleanly.
			if (this.speakingSource !== "none" && this.utts.size > 0) {
				this.flushNextContinuous = true;
			}
		}
		if (task <= 0) this.activeText = (this.activeText ?? "") + text;
		this.enqueueContinuous(this.chunker.push(text), undefined, this.targetFor(task));
	}

	private handleMessageEnd(tab: Tab, task: number, stopReason?: string): void {
		if (this.continuousTab !== tab) return;
		if (this.interruptedTask === task) {
			this.interruptedTask = undefined;
			return;
		}
		if (this.activeTask !== task) return;
		if (stopReason !== "cancelled") {
			this.enqueueContinuous(this.chunker.flush(), undefined, this.targetFor(task));
		}
		this.resetStream();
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

	private handleQuestions(tab: Tab, asked: AskedQuestion[]): void {
		if (this.continuousTab !== tab) return;
		const spoken = formatQuestionsSpeech(asked);
		if (!spoken) return;
		const detected = detectSpeechLanguage(spoken);
		if (detected) this.lastLanguage = detected;
		const lang = detected ?? store.voiceLanguage ?? this.lastLanguage;
		this.enqueueContinuous(prepareBubbleSpeech(spoken), lang);
	}

	private handleApproval(tab: Tab): void {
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
			const spoken = this.prepareUtterance(sentence, lang);
			if (!spoken) continue;
			const flush = this.flushNextContinuous || (this.speakingSource === "bubble" && this.utts.size > 0);
			if (flush) {
				this.flushNextContinuous = false;
				// Drop unstarted queued utterances from the superseded reply or bubble; keep only the currently playing id so its lifecycle finishes cleanly.
				for (const oldId of [...this.utts.keys()]) {
					if (oldId !== this.playingId) this.utts.delete(oldId);
				}
			}
			const id = `c${gen}-${++this.uttSeq}`;
			this.utts.set(id, { source: "continuous", target });
			// When replacing an actively playing utterance (continuous or bubble), loading dots immediately
			// win over the outgoing audio's histogram until the new utterance actually starts playing.
			const replacingActive = flush && this.playingId !== undefined && this.utts.has(this.playingId);
			if (replacingActive) this.pendingHandoffId = id;
			let changed = false;
			if (this.speakingSource !== "continuous") {
				this.speakingSource = "continuous";
				this.speakingBubbleId = undefined;
				this.continuousTarget = target;
				this.resetMeter();
				this.syncSession();
				changed = true;
			} else if (replacingActive && !sameTarget(target, this.continuousTarget)) {
				this.continuousTarget = target;
				changed = true;
			}
			if (this.speakingPhase !== "loading" && (replacingActive || !this.playingId)) {
				this.speakingPhase = "loading";
				changed = true;
			}
			if (changed) this.emit();
			void bridge
				.speak(spoken, { id, ...(lang ? { language: lang } : {}), ...(flush ? { flush: true } : {}) })
				.catch((e) => this.handleSpeakError(gen, id, e));
		}
	}

	private handleSpeakError(gen: number, id: string, e: unknown): void {
		if (this.speechGen !== gen) return;
		this.utts.delete(id);
		if (this.pendingHandoffId === id) {
			this.pendingHandoffId = undefined;
			if (this.playingId && this.utts.has(this.playingId) && this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				this.emit();
			}
		}
		store.flash(errText(e), "bad", 9000);
		if (this.utts.size === 0) this.finishPlayback();
	}

	private syncSourceFrom(id: string | undefined, syncTarget: boolean): boolean {
		const entry = id ? this.utts.get(id) : undefined;
		if (!entry) return false;
		let changed = false;
		if (entry.source !== this.speakingSource) {
			this.speakingSource = entry.source;
			if (entry.source === "continuous") this.speakingBubbleId = undefined;
			changed = true;
		}
		if (syncTarget && this.speakingSource === "continuous" && !sameTarget(entry.target, this.continuousTarget)) {
			this.continuousTarget = entry.target;
			changed = true;
		}
		return changed;
	}

	private acceptLiveFrame(id?: string): boolean {
		if (id && !this.utts.has(id)) return false;
		// While a replacement utterance is loading, loading dots win over the outgoing utterance's bars.
		if (this.pendingHandoffId) {
			if (id !== this.pendingHandoffId) return false;
			this.pendingHandoffId = undefined;
		}
		if (this.speakingPhase !== "playing") {
			this.speakingPhase = "playing";
			this.playingId = id ?? this.playingId;
			this.emit();
		}
		return true;
	}

	private handleSpeechEvent(ev: SpeechEvent): void {
		if (ev.type === "remoteStop") {
			this.disarmAll(true);
			return;
		}
		if (this.speakingSource === "none") return;
		if (ev.type === "start") {
			if (ev.id && !this.utts.has(ev.id)) return;
			this.playingId = ev.id;
			if (this.pendingHandoffId && (!ev.id || ev.id === this.pendingHandoffId)) {
				this.pendingHandoffId = undefined;
			}
			let changed = this.syncSourceFrom(ev.id, true);
			if (!this.pendingHandoffId && this.speakingPhase !== "playing") {
				this.speakingPhase = "playing";
				changed = true;
			}
			if (changed) this.emit();
			if (this.pendingHandoffId) return;
			this.liveBars = this.hasLiveBars || REAL_BAR_PLATFORMS.has(store.platform) ? ZERO_INLINE_BARS : null;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			return;
		}
		if (ev.type === "bars") {
			if (!this.acceptLiveFrame(ev.id)) return;
			if (!Array.isArray(ev.bars) || !ev.bars.length) return;
			this.hasLiveBars = true;
			this.liveBars = downsampleBars(ev.bars, INLINE_BAR_COUNT);
			this.emitMeter();
			return;
		}
		if (ev.type === "pulse") {
			if (!this.acceptLiveFrame(ev.id)) return;
			this.hasSpeechPulse = true;
			this.speechPulseAt = Date.now();
			this.speechPulseSeq++;
			this.emitMeter();
			return;
		}
		if (ev.type === "done") {
			if (ev.id) {
				if (!this.utts.delete(ev.id)) return;
				if (this.playingId === ev.id) this.playingId = undefined;
				if (this.pendingHandoffId === ev.id) this.pendingHandoffId = undefined;
			} else {
				this.utts.clear();
				this.playingId = undefined;
				this.pendingHandoffId = undefined;
			}
			if (ev.error) store.flash(ev.error, "bad", 7000);
			if (this.utts.size === 0) {
				this.finishPlayback();
			} else if (!this.playingId) {
				const nextId = this.utts.keys().next().value;
				let changed = this.syncSourceFrom(nextId, true);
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
		void Promise.resolve(bridge.speechSession(active ? { active: true, title, subtitle } : { active: false })).catch(() => {});
	}

	private resetMeter(): void {
		// Platforms with native PCM metering (macOS, Android) stay flat until real audio frames arrive
		// so the inline bars never show a synthetic sine animation.
		this.liveBars = REAL_BAR_PLATFORMS.has(store.platform) ? ZERO_INLINE_BARS : null;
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
			remoteOwner: this.continuousTab ? undefined : this.remoteOwner,
			speakingSource: this.speakingSource,
			speakingPhase: this.speakingPhase,
			speakingBubbleId: this.speakingBubbleId,
			continuousTask: this.continuousTarget?.task,
			continuousText: this.continuousTarget?.text,
		};
		this.publishOwner();
		for (const fn of this.listeners) fn();
	}
}

function sameRemoteOwner(a?: RemoteSpeechOwner, b?: RemoteSpeechOwner): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.agent === b.agent && a.session === b.session && a.title === b.title && a.speaking === b.speaking && Boolean(a.loading) === Boolean(b.loading);
}

export const readAloud = new ReadAloudController();
