// Compact single-line Voice Mode strip docked directly above the intact Composer (ADR 0010).
// Reuses Pine's exact `<Sound />` bar grammar (`SoundBars`, BANDS = 24) so voice input/output
// matches inline audio playback everywhere in the app without hiding any Composer controls.
import { MicIcon, MicOffIcon, PauseIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { SoundBars } from "@/components/sound";
import { BANDS } from "../../../src/tui/levels.ts";
import type { Tab } from "../model.ts";
import { voiceMode, type VoiceModePhase } from "../voice-mode.ts";

const FLAT_BARS: readonly number[] = Array.from({ length: BANDS }, () => 0);

/** Gentle deterministic speech-formant envelope for active listening/speaking feedback while native audio levels are not streamed yet (PR 3). */
function speechEnvelope(tick: number, phase: "listening" | "speaking"): number[] {
	const speed = phase === "speaking" ? 0.55 : 0.35;
	const t = tick * speed;
	const out = new Array<number>(BANDS);
	for (let i = 0; i < BANDS; i++) {
		// Speech energy sits mostly in lower/mid bands (1..14), trailing cleanly into flat dots on the right.
		const weight = Math.exp(-Math.pow((i - 5.5) / 5.2, 2));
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

function statusLabel(phase: VoiceModePhase, muted: boolean, waitingApproval: boolean, note: string): string {
	if (note) return note;
	if (phase === "speaking") return "Speaking";
	if (waitingApproval) return "Waiting for approval";
	if (muted) return "Muted";
	if (phase === "starting") return "Starting mic…";
	if (phase === "listening") return "Listening";
	if (phase === "thinking") return "Thinking…";
	return "Voice mode";
}

export function VoiceStrip({ tab }: { tab: Tab }) {
	const snap = useSyncExternalStore(
		(cb) => voiceMode.subscribe(cb),
		() => voiceMode.snapshot(),
	);
	const active = snap.tab === tab && snap.phase !== "off";
	const animated = active && (snap.phase === "listening" || snap.phase === "speaking");
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated) return;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), 110);
		return () => clearInterval(id);
	}, [animated]);

	if (!active) return null;

	const speaking = snap.phase === "speaking";
	const bars = animated ? speechEnvelope(tick, speaking ? "speaking" : "listening") : FLAT_BARS;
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
