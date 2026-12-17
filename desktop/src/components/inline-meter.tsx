// Compact 5-bar centered live audio meter for icon buttons (Read Aloud header, bubble speaker,
// and active Mic button). Matches Pine's `<SoundBars />` visual grammar (`src/components/sound.tsx`)
// and optionally swaps to a Stop square on desktop pointer hover only (`@media(hover:hover)`).
import { SquareIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const COUNT = 5;
const FLAT: readonly number[] = Object.freeze([0, 0, 0, 0, 0]);
const CENTER_WEIGHTS: readonly number[] = [0.58, 0.88, 1, 0.88, 0.58];

export interface InlineSoundBarsProps {
	/** 5-bar levels (0..255 each) from live FFT, or null to run a gentle fallback animation. */
	bars?: readonly number[] | null;
	/** Optional real TTS word-pulse metadata (iOS fallback when live FFT bars are unavailable). */
	pulse?: { at: number; seq: number; active: boolean };
	/** Render flat bars with no animation. */
	idle?: boolean;
	/** Show a compact spinner while the speech engine is preparing the first audio frame. */
	loading?: boolean;
	/** Swap bars (or spinner) to a filled Stop square when the parent `.group/audio` button is hovered on hover-capable pointers. */
	stopOnHover?: boolean;
	className?: string;
}

function pulseLevels(at: number, seq: number, tick: number): readonly number[] {
	const elapsed = Math.max(0, Date.now() - at);
	const energy = elapsed < 850 ? Math.exp(-elapsed / 220) : 0;
	if (energy < 0.04) return FLAT;
	const seed = seq * 2.1 + tick * 0.25;
	const out = new Array<number>(COUNT);
	for (let i = 0; i < COUNT; i++) {
		const texture = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(seed * 1.35 + i * 1.45) * Math.cos(seed * 0.61 - i * 0.85));
		out[i] = Math.max(0, Math.min(255, Math.round(CENTER_WEIGHTS[i] * energy * texture * 255)));
	}
	return out;
}

function fallbackLevels(tick: number): readonly number[] {
	const t = tick * 0.5;
	const out = new Array<number>(COUNT);
	for (let i = 0; i < COUNT; i++) {
		const wave = 0.5 + 0.5 * Math.sin(t + i * 1.15) * Math.cos(t * 0.63 - i * 0.52);
		out[i] = Math.max(0, Math.min(255, Math.round(CENTER_WEIGHTS[i] * (48 + wave * 207))));
	}
	return out;
}

export function InlineSoundBars({ bars, pulse, idle = false, loading = false, stopOnHover = false, className }: InlineSoundBarsProps) {
	const animated = !idle && !loading;
	const hasLive = Boolean(bars && bars.length === COUNT);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!animated || hasLive) return;
		const ms = pulse?.active ? 60 : 110;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), ms);
		return () => clearInterval(id);
	}, [animated, hasLive, pulse?.active]);

	const levels = !animated
		? FLAT
		: hasLive && bars
			? bars
			: pulse?.active
				? pulseLevels(pulse.at, pulse.seq, tick)
				: fallbackLevels(tick);

	return (
		<>
			{loading ? (
				<Spinner
					aria-hidden
					className={cn(
						"size-3",
						stopOnHover && "[@media(hover:hover)]:group-hover/audio:hidden",
						className,
					)}
				/>
			) : (
				<span
					data-slot="inline-sound-bars"
					aria-hidden
					className={cn(
						"inline-flex h-3.5 items-center justify-center gap-[1.5px]",
						stopOnHover && "[@media(hover:hover)]:group-hover/audio:hidden",
						className,
					)}
				>
					{levels.map((level, i) => (
						<span
							key={i}
							data-level={level}
							className="min-h-[2px] w-[2px] rounded-full bg-current transition-[height] duration-100 ease-linear"
							style={{ height: `${((1 + (level / 255) * 7) / 8) * 100}%` }}
						/>
					))}
				</span>
			)}
			{stopOnHover ? (
				<SquareIcon
					aria-hidden
					className="hidden size-2.5 fill-current [@media(hover:hover)]:group-hover/audio:block"
				/>
			) : null}
		</>
	);
}
