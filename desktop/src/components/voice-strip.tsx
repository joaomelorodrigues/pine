// Unified single-line audio header welded directly to the top of the Composer `<InputGroup>`
// (`InputGroupAddon align="block-start"`, ADR 0010). Serves both Dictation and Live Voice using
// Pine's exact 24-band `<SoundBars />` grammar (`BANDS = 24`) without hiding any Composer controls.
import { Redo2Icon, RotateCwIcon, SquareIcon, Undo2Icon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { SoundBars } from "@/components/sound";
import { Button } from "@/components/ui/button";
import { InputGroupAddon } from "@/components/ui/input-group";
import { BANDS } from "../../../src/tui/levels.ts";
import type { Tab } from "../model.ts";
import { type VoiceMeterSnapshot, voiceMode, type VoiceModePhase } from "../voice-mode.ts";

const FLAT_BARS: readonly number[] = Object.freeze(Array.from({ length: BANDS }, () => 0));

export interface DictationStripProps {
	phase: "starting" | "listening";
	note: string;
	canUndo: boolean;
	canRedo: boolean;
	onUndo: () => void;
	onRedo: () => void;
	onStop: () => void;
}

interface DictationMeterState {
	liveBars: readonly number[] | null;
	hasLiveBars: boolean;
	micLevel: number;
	micLevelAt: number;
	hasMicLevel: boolean;
	micFloor: number;
	voicePulseAt: number;
	voicePulseSeq: number;
}

const INITIAL_DICTATION_METER: DictationMeterState = {
	liveBars: null,
	hasLiveBars: false,
	micLevel: 0,
	micLevelAt: 0,
	hasMicLevel: false,
	micFloor: -1,
	voicePulseAt: 0,
	voicePulseSeq: 0,
};

// Isolated high-frequency (~10 Hz) meter store for Dictation so Composer never re-renders on audio ticks.
let dictationMeter: DictationMeterState = { ...INITIAL_DICTATION_METER };
const dictationListeners = new Set<() => void>();
function emitDictationMeter(): void {
	dictationMeter = { ...dictationMeter };
	for (const fn of dictationListeners) fn();
}

export function resetDictationMeter(): void {
	dictationMeter = { ...INITIAL_DICTATION_METER };
	emitDictationMeter();
}

export function pushDictationBars(bars: number[]): void {
	if (!Array.isArray(bars) || bars.length !== BANDS) return;
	dictationMeter.hasLiveBars = true;
	dictationMeter.liveBars = bars;
	emitDictationMeter();
}

export function pushDictationLevel(level: number): void {
	if (dictationMeter.hasLiveBars) return;
	const raw = Math.max(0, Math.min(1, level));
	dictationMeter.hasMicLevel = true;
	if (dictationMeter.micFloor < 0) {
		dictationMeter.micFloor = raw;
	} else {
		const rate = raw < dictationMeter.micFloor ? 0.35 : 0.04;
		dictationMeter.micFloor += (raw - dictationMeter.micFloor) * rate;
	}
	const above = Math.max(0, raw - (dictationMeter.micFloor + 0.06));
	const denom = Math.max(0.18, 1 - (dictationMeter.micFloor + 0.06));
	dictationMeter.micLevel = Math.max(0, Math.min(1, (above / denom) ** 0.72));
	dictationMeter.micLevelAt = Date.now();
	emitDictationMeter();
}

export function pushDictationPulse(): void {
	if (dictationMeter.hasLiveBars) return;
	dictationMeter.voicePulseAt = Date.now();
	dictationMeter.voicePulseSeq++;
	emitDictationMeter();
}

function subscribeDictationMeter(cb: () => void): () => void {
	dictationListeners.add(cb);
	return () => dictationListeners.delete(cb);
}

function getDictationMeter(): DictationMeterState {
	return dictationMeter;
}

/** Shape a real-time speech energy value (`0..1`) across the 24 speech-formant bands. */
function levelBars(energy: number, seed: number, center = 5.5): readonly number[] {
	const clamped = Math.max(0, Math.min(1, energy));
	if (clamped < 0.04) return FLAT_BARS;
	const out = new Array<number>(BANDS);
	for (let i = 0; i < BANDS; i++) {
		// Speech formants sit mostly in low/mid bands, shifting subtly with each word and trailing off cleanly.
		const weight = Math.exp(-(((i - center) / 5.4) ** 2));
		if (weight < 0.08) {
			out[i] = 0;
			continue;
		}
		const texture = 0.48 + 0.52 * (0.5 + 0.5 * Math.sin(seed * 1.35 + i * 1.25) * Math.cos(seed * 0.61 - i * 0.75));
		out[i] = Math.max(0, Math.min(255, Math.round(weight * clamped * texture * 255)));
	}
	return out;
}

/** Gentle fallback animation for platforms that do not emit live mic levels or TTS word pulses. */
function fallbackEnvelope(tick: number, phase: "listening" | "speaking"): number[] {
	const speed = phase === "speaking" ? 0.55 : 0.35;
	const t = tick * speed;
	const out = new Array<number>(BANDS);
	for (let i = 0; i < BANDS; i++) {
		const weight = Math.exp(-(((i - 5.5) / 5.2) ** 2));
		if (weight < 0.08) {
			out[i] = 0;
			continue;
		}
		const wave = 0.5 + 0.5 * Math.sin(t + i * 0.85) * Math.cos(t * 0.63 - i * 0.42);
		const boost = phase === "speaking" ? 235 : 195;
		out[i] = Math.max(0, Math.min(255, Math.round(weight * (55 + wave * boost))));
	}
	return out;
}

function barsForListening(
	meter: Pick<VoiceMeterSnapshot, "liveBars" | "hasMicLevel" | "micLevel" | "micLevelAt" | "voicePulseAt" | "voicePulseSeq">,
	tick: number,
): readonly number[] {
	if (meter.liveBars) return meter.liveBars;
	const now = Date.now();
	if (meter.hasMicLevel || meter.voicePulseAt > 0) {
		const rmsAge = meter.micLevelAt ? Math.max(0, now - meter.micLevelAt) : Number.POSITIVE_INFINITY;
		const rmsEnergy = rmsAge < 850 ? meter.micLevel * Math.exp(-rmsAge / 300) : 0;
		const wordAge = meter.voicePulseAt ? Math.max(0, now - meter.voicePulseAt) : Number.POSITIVE_INFINITY;
		const wordEnergy = wordAge < 750 ? 0.95 * Math.exp(-wordAge / 210) : 0;
		const energy = Math.max(rmsEnergy, wordEnergy);
		const center = 4.5 + ((meter.voicePulseSeq * 2.3) % 4.5);
		return levelBars(energy, meter.voicePulseSeq * 1.9 + tick * 0.45, center);
	}
	return fallbackEnvelope(tick, "listening");
}

function barsFor(phase: VoiceModePhase, meter: VoiceMeterSnapshot, tick: number): readonly number[] {
	if (meter.liveBars) return meter.liveBars;
	if (phase === "listening") return barsForListening(meter, tick);
	if (phase === "speaking") {
		const now = Date.now();
		if (meter.hasSpeechPulse) {
			const elapsed = Math.max(0, now - meter.speechPulseAt);
			const energy = elapsed < 850 ? Math.exp(-elapsed / 220) : 0;
			const center = 4.2 + ((meter.speechPulseSeq * 3.1) % 5.2);
			return levelBars(energy, meter.speechPulseSeq * 2.1 + tick * 0.25, center);
		}
		return fallbackEnvelope(tick, "speaking");
	}
	return FLAT_BARS;
}

function statusLabel(phase: VoiceModePhase, muted: boolean, waitingApproval: boolean, note: string): string {
	if (note) return note;
	if (phase === "speaking") return "Speaking";
	if (waitingApproval) return "Waiting for approval";
	if (muted) return "Paused";
	if (phase === "starting") return "Starting mic…";
	if (phase === "listening") return "Listening";
	return "Voice mode";
}

export function VoiceStrip({ tab, dictation }: { tab: Tab; dictation?: DictationStripProps | null }) {
	const snap = useSyncExternalStore(
		(cb) => voiceMode.subscribe(cb),
		() => voiceMode.snapshot(),
	);
	const meter = useSyncExternalStore(
		(cb) => voiceMode.subscribeMeter(cb),
		() => voiceMode.meterSnapshot(),
	);
	const dictMeter = useSyncExternalStore(subscribeDictationMeter, getDictationMeter);

	const liveActive = snap.tab === tab && snap.phase !== "off";
	const dictActive = Boolean(dictation) && !liveActive;
	const animated = liveActive
		? snap.phase === "listening" || snap.phase === "speaking"
		: dictActive && dictation?.phase === "listening";
	const hasLiveBars = liveActive ? Boolean(meter.liveBars) : Boolean(dictMeter.liveBars);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated || hasLiveBars) return;
		const live = liveActive
			? (snap.phase === "speaking" && meter.hasSpeechPulse) || (snap.phase === "listening" && (meter.hasMicLevel || meter.voicePulseAt > 0))
			: dictMeter.hasMicLevel || dictMeter.voicePulseAt > 0;
		const ms = live ? 60 : 110;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), ms);
		return () => clearInterval(id);
	}, [animated, hasLiveBars, liveActive, snap.phase, meter.hasMicLevel, meter.voicePulseAt, meter.hasSpeechPulse, dictMeter.hasMicLevel, dictMeter.voicePulseAt]);

	if (!liveActive && !dictActive) return null;

	if (dictActive && dictation) {
		const bars = animated ? barsForListening(dictMeter, tick) : FLAT_BARS;
		const label = dictation.note || (dictation.phase === "starting" ? "Starting mic…" : "Dictating");
		return (
			<InputGroupAddon
				align="block-start"
				data-slot="voice-strip"
				data-mode="dictation"
				data-phase={dictation.phase}
				className="justify-between gap-2.5 border-b border-border/80 bg-muted/35 px-2.5 py-1.5 text-foreground @max-sm/bar:px-2"
			>
				<div className="flex min-w-0 items-center gap-2">
					<SoundBars bars={bars} idle={!animated} align="center" />
					<span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{label}</span>
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{dictation.canUndo ? (
						<Button
							size="icon-xs"
							variant="ghost"
							className="size-6 text-muted-foreground hover:text-foreground"
							onClick={dictation.onUndo}
							aria-label="Undo last spoken phrase"
							data-action="dictation-undo"
						>
							<Undo2Icon className="size-3.5" />
						</Button>
					) : null}
					{dictation.canRedo ? (
						<Button
							size="icon-xs"
							variant="ghost"
							className="size-6 text-muted-foreground hover:text-foreground"
							onClick={dictation.onRedo}
							aria-label="Redo spoken phrase"
							data-action="dictation-redo"
						>
							<Redo2Icon className="size-3.5" />
						</Button>
					) : null}
					<Button
						size="icon-xs"
						variant="ghost"
						className="size-6 text-muted-foreground hover:text-foreground"
						onClick={dictation.onStop}
						aria-label="Stop dictation"
						data-action="dictation-stop"
					>
						<XIcon className="size-3.5" />
					</Button>
				</div>
			</InputGroupAddon>
		);
	}

	const speaking = snap.phase === "speaking";
	const bars = animated ? barsFor(snap.phase, meter, tick) : FLAT_BARS;
	const label = statusLabel(snap.phase, snap.muted, snap.waitingApproval, snap.note);

	return (
		<InputGroupAddon
			align="block-start"
			data-slot="voice-strip"
			data-mode="voice"
			data-phase={snap.phase}
			className="justify-between gap-2.5 border-b border-border/80 bg-muted/35 px-2.5 py-1.5 text-foreground @max-sm/bar:px-2"
		>
			<div className="flex min-w-0 items-center gap-2">
				<SoundBars bars={bars} idle={!animated} align="center" />
				<span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{label}</span>
			</div>

			<div className="flex shrink-0 items-center gap-1">
				{speaking ? (
					<Button
						size="xs"
						variant="outline"
						className="h-6 gap-1 px-2 text-xs"
						onClick={() => voiceMode.interrupt()}
						data-action="voice-interrupt"
					>
						<SquareIcon className="size-2 fill-current" />
						Interrupt
					</Button>
				) : snap.errorPaused ? (
					<Button
						size="xs"
						variant="outline"
						className="h-6 gap-1 px-2 text-xs"
						onClick={() => voiceMode.retry()}
						data-action="voice-retry"
					>
						<RotateCwIcon className="size-3" />
						Retry
					</Button>
				) : null}
				<Button
					size="icon-xs"
					variant="ghost"
					className="size-6 text-muted-foreground hover:text-foreground"
					onClick={() => void voiceMode.stop()}
					aria-label="Exit voice mode"
					data-action="voice-exit"
				>
					<XIcon className="size-3.5" />
				</Button>
			</div>
		</InputGroupAddon>
	);
}
