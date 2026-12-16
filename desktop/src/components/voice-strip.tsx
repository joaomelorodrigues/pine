// Compact single-line Voice Mode strip docked directly above the intact Composer (ADR 0010).
// Reuses Pine's exact `<Sound />` bar grammar (`SoundBars`, BANDS = 24) so voice input/output
// matches inline audio playback everywhere in the app without hiding any Composer controls.
import { MicIcon, MicOffIcon, PauseIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { SoundBars } from "@/components/sound";
import { Button } from "@/components/ui/button";
import { BANDS } from "../../../src/tui/levels.ts";
import type { Tab } from "../model.ts";
import { type VoiceMeterSnapshot, voiceMode, type VoiceModePhase } from "../voice-mode.ts";

const FLAT_BARS: readonly number[] = Array.from({ length: BANDS }, () => 0);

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

function barsFor(phase: VoiceModePhase, meter: VoiceMeterSnapshot, tick: number): readonly number[] {
	if (meter.liveBars) return meter.liveBars;
	const now = Date.now();
	if (phase === "listening") {
		if (meter.hasMicLevel || meter.voicePulseAt > 0) {
			// Combine live RMS above room floor (decayed so sparse ~640 ms Android SODA updates
			// never stick) with crisp word-arrival pulses from streaming STT partials.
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
	if (phase === "speaking") {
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
	if (muted) return "Muted";
	if (phase === "starting") return "Starting mic…";
	if (phase === "listening") return "Listening";
	return "Voice mode";
}

export function VoiceStrip({ tab }: { tab: Tab }) {
	const snap = useSyncExternalStore(
		(cb) => voiceMode.subscribe(cb),
		() => voiceMode.snapshot(),
	);
	const meter = useSyncExternalStore(
		(cb) => voiceMode.subscribeMeter(cb),
		() => voiceMode.meterSnapshot(),
	);
	const active = snap.tab === tab && snap.phase !== "off";
	const animated = active && (snap.phase === "listening" || snap.phase === "speaking");
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated || meter.liveBars) return;
		const live = (snap.phase === "speaking" && meter.hasSpeechPulse) || (snap.phase === "listening" && (meter.hasMicLevel || meter.voicePulseAt > 0));
		const ms = live ? 60 : 110;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), ms);
		return () => clearInterval(id);
	}, [animated, meter.liveBars, snap.phase, meter.hasMicLevel, meter.voicePulseAt, meter.hasSpeechPulse]);

	if (!active) return null;

	const speaking = snap.phase === "speaking";
	const bars = animated ? barsFor(snap.phase, meter, tick) : FLAT_BARS;
	const label = statusLabel(snap.phase, snap.muted, snap.waitingApproval, snap.note);

	return (
		<div
			data-slot="voice-strip"
			data-phase={snap.phase}
			className="flex items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm"
		>
			<div className="flex min-w-0 items-center gap-2.5">
				<Button
					variant="outline"
					size="icon-sm"
					className="shrink-0"
					onClick={() => (speaking ? voiceMode.interrupt() : voiceMode.toggleMute())}
					aria-label={speaking ? "Stop speaking and listen" : snap.muted ? "Unmute microphone" : "Mute microphone"}
				>
					{speaking ? <PauseIcon /> : snap.muted ? <MicOffIcon /> : <MicIcon />}
				</Button>
				<SoundBars bars={bars} idle={!animated} />
				<span className="min-w-0 truncate text-xs text-muted-foreground">{label}</span>
			</div>

			<div className="flex shrink-0 items-center gap-1">
				{speaking ? (
					<Button
						size="sm"
						variant="outline"
						className="h-7 gap-1.5 px-2.5 text-xs"
						onClick={() => voiceMode.interrupt()}
						data-action="voice-interrupt"
					>
						<SquareIcon className="size-2.5 fill-current" />
						Interrupt
					</Button>
				) : null}
				<Button
					size="icon-sm"
					variant="ghost"
					className="size-7 text-muted-foreground hover:text-foreground"
					onClick={() => voiceMode.stop()}
					aria-label="Exit voice mode"
					data-action="voice-exit"
				>
					<XIcon className="size-3.5" />
				</Button>
			</div>
		</div>
	);
}
