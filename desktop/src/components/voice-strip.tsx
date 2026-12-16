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

// Isolated ~10 Hz FFT bar store for Dictation so Composer never re-renders on audio ticks.
let dictationBars: readonly number[] | null = null;
const dictationListeners = new Set<() => void>();
function emitDictationBars(): void {
	for (const fn of dictationListeners) fn();
}

export function resetDictationMeter(): void {
	if (dictationBars === null) return;
	dictationBars = null;
	emitDictationBars();
}

export function pushDictationBars(bars: number[]): void {
	if (!Array.isArray(bars) || bars.length !== BANDS) return;
	dictationBars = bars;
	emitDictationBars();
}

function subscribeDictationBars(cb: () => void): () => void {
	dictationListeners.add(cb);
	return () => dictationListeners.delete(cb);
}

function getDictationBars(): readonly number[] | null {
	return dictationBars;
}

/** Shape a speech word-pulse energy value (`0..1`) across the 24 bands (iOS TTS fallback). */
function pulseBars(energy: number, seed: number, center: number): readonly number[] {
	const clamped = Math.max(0, Math.min(1, energy));
	if (clamped < 0.04) return FLAT_BARS;
	const out = new Array<number>(BANDS);
	for (let i = 0; i < BANDS; i++) {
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

/** Gentle fallback animation for platforms that do not emit live 24-band FFT bars. */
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

function barsFor(phase: VoiceModePhase, meter: VoiceMeterSnapshot, tick: number): readonly number[] {
	if (meter.liveBars) return meter.liveBars;
	if (phase === "listening") return fallbackEnvelope(tick, "listening");
	if (phase === "speaking") {
		if (meter.hasSpeechPulse) {
			const elapsed = Math.max(0, Date.now() - meter.speechPulseAt);
			const energy = elapsed < 850 ? Math.exp(-elapsed / 220) : 0;
			const center = 4.2 + ((meter.speechPulseSeq * 3.1) % 5.2);
			return pulseBars(energy, meter.speechPulseSeq * 2.1 + tick * 0.25, center);
		}
		return fallbackEnvelope(tick, "speaking");
	}
	return FLAT_BARS;
}

function statusLabel(phase: VoiceModePhase, waitingApproval: boolean, note: string): string {
	if (note) return note;
	if (phase === "speaking") return "Speaking";
	if (waitingApproval) return "Waiting for approval";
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
	const dictBars = useSyncExternalStore(subscribeDictationBars, getDictationBars);

	const liveActive = snap.tab === tab && snap.phase !== "off";
	const dictActive = Boolean(dictation) && !liveActive;
	const animated = liveActive
		? snap.phase === "listening" || snap.phase === "speaking"
		: dictActive && dictation?.phase === "listening";
	const hasLiveBars = liveActive ? Boolean(meter.liveBars) : Boolean(dictBars);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated || hasLiveBars) return;
		const ms = liveActive && snap.phase === "speaking" && meter.hasSpeechPulse ? 60 : 110;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), ms);
		return () => clearInterval(id);
	}, [animated, hasLiveBars, liveActive, snap.phase, meter.hasSpeechPulse]);

	if (!liveActive && !dictActive) return null;

	if (dictActive && dictation) {
		const bars = animated ? (dictBars ?? fallbackEnvelope(tick, "listening")) : FLAT_BARS;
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
					{dictation.canUndo || dictation.canRedo ? (
						<>
							<Button
								size="xs"
								variant="outline"
								className="h-6 gap-1 px-2 text-xs"
								disabled={!dictation.canUndo}
								onClick={dictation.onUndo}
								aria-label="Undo last spoken phrase"
								data-action="dictation-undo"
							>
								<Undo2Icon className="size-3" />
								Undo
							</Button>
							<Button
								size="icon-xs"
								variant="outline"
								className="size-6"
								disabled={!dictation.canRedo}
								onClick={dictation.onRedo}
								aria-label="Redo spoken phrase"
								data-action="dictation-redo"
							>
								<Redo2Icon className="size-3" />
							</Button>
						</>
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
	const label = statusLabel(snap.phase, snap.waitingApproval, snap.note);

	return (
		<InputGroupAddon
			align="block-start"
			data-slot="voice-strip"
			data-mode="voice"
			data-phase={snap.phase}
			data-full-duplex={snap.fullDuplex ? "true" : "false"}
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
