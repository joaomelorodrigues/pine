// Compact single-line dictation strip welded to the top of the Composer `<InputGroup>`
// (`InputGroupAddon align="block-start"`). Keeps Pine's 24-band `<SoundBars />` visible above the
// composer during both tap and push-to-talk dictation so live audio levels remain readable even
// when a finger covers the Mic button.
import { Redo2Icon, Undo2Icon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { SoundBars } from "@/components/sound";
import { Button } from "@/components/ui/button";
import { InputGroupAddon } from "@/components/ui/input-group";
import { BANDS } from "../../../src/tui/levels.ts";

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

export function subscribeDictationBars(cb: () => void): () => void {
	dictationListeners.add(cb);
	return () => dictationListeners.delete(cb);
}

export function getDictationBars(): readonly number[] | null {
	return dictationBars;
}

/** Gentle fallback animation for platforms that do not emit live 24-band FFT bars. */
function fallbackEnvelope(tick: number): number[] {
	const t = tick * 0.35;
	const out = new Array<number>(BANDS);
	for (let i = 0; i < BANDS; i++) {
		const weight = Math.exp(-(((i - 5.5) / 5.2) ** 2));
		if (weight < 0.08) {
			out[i] = 0;
			continue;
		}
		const wave = 0.5 + 0.5 * Math.sin(t + i * 0.85) * Math.cos(t * 0.63 - i * 0.42);
		out[i] = Math.max(0, Math.min(255, Math.round(weight * (55 + wave * 195))));
	}
	return out;
}

export function DictationStrip({ dictation }: { dictation?: DictationStripProps | null }) {
	const dictBars = useSyncExternalStore(subscribeDictationBars, getDictationBars);
	const animated = Boolean(dictation && dictation.phase === "listening");
	const hasLiveBars = Boolean(dictBars);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated || hasLiveBars) return;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), 110);
		return () => clearInterval(id);
	}, [animated, hasLiveBars]);

	if (!dictation) return null;

	const bars = animated ? (dictBars ?? fallbackEnvelope(tick)) : FLAT_BARS;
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
