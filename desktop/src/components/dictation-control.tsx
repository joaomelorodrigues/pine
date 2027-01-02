// Shared tap & push-to-talk speech dictation hook + Mic button used by both
// `Composer` (local chats) and `LiveShareComposer` (P2P guest rooms).
import { MicIcon } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { INLINE_BAR_COUNT, InlineSoundBars, ZERO_INLINE_BARS } from "@/components/inline-meter";
import { InputGroupButton } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getDictationBars, pushDictationBars, resetDictationMeter, subscribeDictationBars } from "@/components/voice-strip";
import { cn } from "@/lib/utils";
import { bridge } from "../bridge.ts";
import { store, type Tab, useSignal } from "../model.ts";
import { readAloud, supportsSpeech } from "../read-aloud.ts";
import { errText, shortcut } from "../text.ts";
import { downsampleBars } from "../voice-speech.ts";

const PTT_HOLD_MS = 300;
const REAL_MIC_BAR_PLATFORMS = new Set(["darwin", "android", "ios"]);

type MicHoldState = {
	pointerId: number;
	startedAt: number;
	wasActive: boolean;
	isPtt: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

// The bridge has one recogniser per window. Starting in another split replaces it without a done event.
let dictating: { tab: Tab; release: () => void } | undefined;

/** Live 6-bar meter inside the Mic button, subscribed directly to the dictation bar store so composers never re-render at 10 Hz. */
function DictationMicBars({ active, stopOnHover }: { active: boolean; stopOnHover: boolean }) {
	const raw = useSyncExternalStore(subscribeDictationBars, getDictationBars);
	const bars = raw ? downsampleBars(raw, INLINE_BAR_COUNT) : REAL_MIC_BAR_PLATFORMS.has(store.platform) ? ZERO_INLINE_BARS : null;
	return <InlineSoundBars bars={bars} loading={!active} stopOnHover={stopOnHover} />;
}

export interface DictationController {
	voice: "off" | "starting" | "listening";
	voiceNote: string;
	canUndoVoice: boolean;
	canRedoVoice: boolean;
	dictateMode: "tap" | "ptt";
	/** Draft text captured right before dictation started (restored on Escape). */
	typedBeforeVoice: () => string;
	/** `cancel`: discard further partials immediately; otherwise let final words land. */
	endVoice: (cancel: boolean) => void;
	undoVoice: () => void;
	redoVoice: () => void;
	onMicPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
	onMicPointerEnd: (e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => void;
	onMicClick: () => void;
}

/**
 * Tap-to-dictate + push-to-talk controller bound to a `Tab`'s draft.
 * What is heard is appended after what was typed and is never auto-sent.
 */
export function useDictation({
	tab,
	setDraft,
	areaRef,
	touch,
	enabled = true,
}: {
	tab: Tab;
	setDraft: (value: string) => void;
	areaRef: RefObject<HTMLTextAreaElement | null>;
	touch: boolean;
	enabled?: boolean;
}): DictationController {
	const [voice, setVoice] = useState<"off" | "starting" | "listening">("off");
	const [voiceNote, setVoiceNote] = useState("");
	const [canUndoVoice, setCanUndoVoice] = useState(false);
	const [canRedoVoice, setCanRedoVoice] = useState(false);
	const [dictateMode, setDictateMode] = useState<"tap" | "ptt">("tap");

	const voiceCheckpoints = useRef<string[]>([]);
	const voiceRedoStack = useRef<string[]>([]);
	const voicePauseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const voiceUndoRef = useRef<(() => void) | undefined>(undefined);
	const voiceRedoRef = useRef<(() => void) | undefined>(undefined);
	const voiceRestarting = useRef(false);
	const micHold = useRef<MicHoldState | null>(null);
	const typed = useRef("");
	const setDraftRef = useRef(setDraft);
	setDraftRef.current = setDraft;
	const touchRef = useRef(touch);
	touchRef.current = touch;

	const heard = (said: string) => `${typed.current}${typed.current && !/\s$/.test(typed.current) && said ? " " : ""}${said}`;

	const endVoice = (cancel: boolean) => {
		if (dictating?.tab !== tab) return;
		const hard = cancel || voiceRestarting.current;
		if (hard) dictating.release();
		void bridge.voiceStop(hard);
	};

	const clearMicHold = () => {
		if (micHold.current?.timer) clearTimeout(micHold.current.timer);
		micHold.current = null;
	};

	const dictate = async (startOnly = false) => {
		if (!enabled) return;
		if (dictating?.tab === tab) return startOnly ? undefined : endVoice(false);
		if (!supportsSpeech(store.platform)) {
			return store.flash("Voice input needs the Pine app on macOS, Windows, Linux, Android or iOS, which recognise speech on the device itself.");
		}
		// Silence active Read Aloud playback immediately without disarming continuous mode in the header.
		readAloud.interrupt();
		dictating?.release();
		typed.current = tab.draft;
		voiceCheckpoints.current = [tab.draft];
		voiceRedoStack.current = [];
		clearTimeout(voicePauseTimer.current);
		voicePauseTimer.current = undefined;
		setCanUndoVoice(false);
		setCanRedoVoice(false);
		setDictateMode("tap");
		resetDictationMeter();
		setVoice("starting");
		let ignoringNative = false;
		let restartSeq = 0;
		const release = () => {
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			voiceCheckpoints.current = [];
			voiceRedoStack.current = [];
			voiceUndoRef.current = undefined;
			voiceRedoRef.current = undefined;
			voiceRestarting.current = false;
			setCanUndoVoice(false);
			setCanRedoVoice(false);
			unsubscribe();
			dictating = undefined;
			resetDictationMeter();
			setDictateMode("tap");
			setVoice("off");
			setVoiceNote("");
		};
		const scheduleCheckpoint = (draft: string) => {
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = setTimeout(() => {
				voicePauseTimer.current = undefined;
				if (dictating?.release !== release) return;
				const last = voiceCheckpoints.current[voiceCheckpoints.current.length - 1];
				if (draft !== last) {
					voiceCheckpoints.current.push(draft);
					setCanUndoVoice(voiceCheckpoints.current.length > 1);
				}
			}, 1100);
		};
		const restoreDraft = (target: string) => {
			typed.current = target;
			setDraftRef.current(target);
			setCanUndoVoice(voiceCheckpoints.current.length > 1 || target !== (voiceCheckpoints.current[0] ?? ""));
			setCanRedoVoice(voiceRedoStack.current.length > 0);
			// Quietly reset the native recogniser buffer so restored words never drift on the next partial.
			const seq = ++restartSeq;
			ignoringNative = true;
			voiceRestarting.current = true;
			void bridge
				.voiceStop(true)
				.catch(() => {})
				.then(() => new Promise<void>((r) => setTimeout(r, 180)))
				.then(async () => {
					if (dictating?.release !== release || restartSeq !== seq) return;
					ignoringNative = false;
					voiceRestarting.current = false;
					resetDictationMeter();
					try {
						await bridge.voiceStart(store.voiceLanguage);
					} catch (e) {
						if (dictating?.release !== release || restartSeq !== seq) return;
						release();
						store.flash(errText(e), "bad", 9000);
					}
				});
		};
		voiceUndoRef.current = () => {
			if (dictating?.release !== release) return;
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			const current = tab.draft;
			const stack = voiceCheckpoints.current;
			while (stack.length > 1 && stack[stack.length - 1] === current) stack.pop();
			const target = stack[stack.length - 1] ?? "";
			if (current !== target) voiceRedoStack.current.push(current);
			restoreDraft(target);
		};
		voiceRedoRef.current = () => {
			if (dictating?.release !== release || !voiceRedoStack.current.length) return;
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			const current = tab.draft;
			const target = voiceRedoStack.current.pop()!;
			const stack = voiceCheckpoints.current;
			if (stack[stack.length - 1] !== current) stack.push(current);
			if (stack[stack.length - 1] !== target) stack.push(target);
			restoreDraft(target);
		};
		const unsubscribe = bridge.onVoice((m: { type: string; text?: string; state?: string; error?: string; bars?: number[] }) => {
			if (dictating?.release !== release || ignoringNative) return;
			if (m.type === "ready") setVoice("listening");
			else if (m.type === "bars" && Array.isArray(m.bars)) pushDictationBars(m.bars);
			else if (m.type === "model") setVoiceNote(m.state === "downloading" ? "downloading the speech model for this language (only once)" : "");
			else if (m.type === "partial") {
				const next = heard(m.text ?? "");
				setDraftRef.current(next);
				if (voiceRedoStack.current.length && next !== typed.current) {
					voiceRedoStack.current = [];
					setCanRedoVoice(false);
				}
				const base = voiceCheckpoints.current[0] ?? "";
				setCanUndoVoice(next !== base || voiceCheckpoints.current.length > 1);
				if ((m.text ?? "").trim()) {
					scheduleCheckpoint(next);
				}
			} else if (m.type === "done") {
				release();
				if (m.text) setDraftRef.current(heard(m.text));
				if (m.error) store.flash(m.error, "bad", 8000);
				if (!touchRef.current && store.active === tab) areaRef.current?.focus();
			}
		});
		dictating = { tab, release };
		try {
			await bridge.voiceStart(store.voiceLanguage);
			if (dictating?.release === release) store.noteDictationUsed(tab.key);
		} catch (e) {
			if (dictating?.release !== release) return;
			release();
			store.flash(errText(e), "bad", 9000);
		}
	};

	const onMicPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
		if (!enabled) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic or unsupported pointer capture
		}
		clearMicHold();
		const wasActive = dictating?.tab === tab;
		const state: MicHoldState = {
			pointerId: e.pointerId,
			startedAt: Date.now(),
			wasActive,
			isPtt: false,
		};
		micHold.current = state;
		if (!wasActive) {
			void dictate();
			state.timer = setTimeout(() => {
				if (micHold.current !== state) return;
				state.isPtt = true;
				state.timer = undefined;
				setDictateMode("ptt");
			}, PTT_HOLD_MS);
		}
	};

	const onMicPointerEnd = (e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
		const state = micHold.current;
		if (!state || state.pointerId !== e.pointerId) return;
		if (state.timer) {
			clearTimeout(state.timer);
			state.timer = undefined;
		}
		try {
			if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {
			// Capture already released
		}
		if (state.wasActive) {
			if (!cancelled) endVoice(false);
		} else {
			const held = state.isPtt || Date.now() - state.startedAt >= PTT_HOLD_MS;
			// Release in Push-to-Talk mode stops recording and leaves the text in the composer draft (never auto-sent).
			if (held || cancelled) endVoice(false);
		}
		if (cancelled) {
			micHold.current = null;
		} else {
			setTimeout(() => {
				if (micHold.current === state) micHold.current = null;
			}, 0);
		}
	};

	const onMicClick = () => {
		if (!enabled) return;
		if (micHold.current) {
			micHold.current = null;
			return;
		}
		void dictate();
	};

	useEffect(() => {
		if (!enabled) {
			clearMicHold();
			endVoice(true);
		}
	}, [enabled]);

	useEffect(
		() => () => {
			clearMicHold();
			endVoice(true);
		},
		[tab],
	);

	// Signals reach every visible split. Only the active conversation takes the command.
	useSignal("voice", () => {
		if (enabled && store.active === tab) void dictate();
	});
	useSignal("assist", () => {
		if (enabled && store.active === tab && store.takePendingAssist()) void dictate(true);
	});
	useEffect(() => {
		if (enabled && store.active === tab && store.takePendingAssist()) void dictate(true);
	}, [tab, enabled, store.active]);

	return {
		voice,
		voiceNote,
		canUndoVoice,
		canRedoVoice,
		dictateMode,
		typedBeforeVoice: () => typed.current,
		endVoice,
		undoVoice: () => voiceUndoRef.current?.(),
		redoVoice: () => voiceRedoRef.current?.(),
		onMicPointerDown,
		onMicPointerEnd,
		onMicClick,
	};
}

/** Shared Mic button with live 6-bar meter and tap/hold tooltip. */
export function DictationMicButton({
	dictation,
	disabled,
	className,
}: {
	dictation: DictationController;
	disabled?: boolean;
	className?: string;
}) {
	if (!supportsSpeech(store.platform)) return null;
	const { voice, dictateMode, onMicPointerDown, onMicPointerEnd, onMicClick } = dictation;
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<InputGroupButton
						size="icon-sm"
						className={cn("@max-sm/bar:size-7 touch-none select-none", voice !== "off" && "group/audio", disabled && "aria-disabled:opacity-50", className)}
						variant={voice !== "off" ? "secondary" : "ghost"}
						aria-pressed={voice !== "off"}
						aria-disabled={disabled || undefined}
						data-action="dictate"
						data-mode={voice !== "off" ? dictateMode : undefined}
						onPointerDown={disabled ? undefined : onMicPointerDown}
						onPointerUp={disabled ? undefined : (e) => onMicPointerEnd(e, false)}
						onPointerCancel={disabled ? undefined : (e) => onMicPointerEnd(e, true)}
						onContextMenu={(e) => e.preventDefault()}
						onClick={disabled ? undefined : onMicClick}
						aria-label={voice === "off" ? "Dictate the message (tap or hold)" : dictateMode === "ptt" ? "Release to stop dictating" : "Stop listening"}
					/>
				}
			>
				{voice !== "off" ? <DictationMicBars active={voice === "listening"} stopOnHover={dictateMode === "tap"} /> : <MicIcon />}
			</TooltipTrigger>
			<TooltipContent side="top">
				{voice === "off" ? "Tap to dictate, or hold to talk" : dictateMode === "ptt" ? "Release to stop" : "Stop listening"}
				{voice === "off" ? <Kbd>{shortcut("⌃R")}</Kbd> : null}
			</TooltipContent>
		</HoverTooltip>
	);
}
