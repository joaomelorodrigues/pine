// Dynamic Lucide `audio-lines` SVG meter for icon buttons (Read Aloud header, bubble speaker,
// and active Mic button). Uses the exact 6-bar 24×24 Lucide `audio-lines` geometry (`x = 2..22`,
// width `2`, round caps `rx = 1`), animates each bar's height from live 6-band FFT / pulse data,
// bounces the 6 resting dots while loading, and optionally swaps to Stop on hover (`@media(hover:hover)`).
import { SquareIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/** Number of bars in the Lucide `audio-lines` silhouette (divides 24 FFT bands evenly: 4 bands/bar). */
export const INLINE_BAR_COUNT = 6;
export const ZERO_INLINE_BARS: readonly number[] = Object.freeze([0, 0, 0, 0, 0, 0]);

// Exact Lucide `audio-lines` column centers (viewBox 0 0 24 24, strokeWidth 2, round cap).
const BAR_X: readonly number[] = [2, 6, 10, 14, 18, 22];
// Max visual bar heights (2..20 in 24×24 viewBox) echoing Lucide `audio-lines`'s dual-peak silhouette.
const BAR_MAX_H: readonly number[] = [9, 16, 20, 13, 18, 9];
const MIN_H = 2;
const CENTER_Y = 12;

interface InlineSoundBarsProps {
	/** 6-bar levels (0..255 each) from live FFT, or null to run a gentle fallback animation. */
	bars?: readonly number[] | null;
	/** Optional real TTS word-pulse metadata (iOS fallback when live FFT bars are unavailable). */
	pulse?: { at: number; seq: number; active: boolean };
	/** Animate the 6 resting dots (`......`) while speech is loading; wins over live histogram bars. */
	loading?: boolean;
	/** Swap bars (or loading dots) to a filled Stop square when the parent `.group/audio` button is hovered on hover-capable pointers. */
	stopOnHover?: boolean;
	className?: string;
}

function pulseLevels(at: number, seq: number, tick: number): readonly number[] {
	const elapsed = Math.max(0, Date.now() - at);
	const energy = elapsed < 850 ? Math.exp(-elapsed / 220) : 0;
	if (energy < 0.04) return ZERO_INLINE_BARS;
	const seed = seq * 2.1 + tick * 0.25;
	const out = new Array<number>(INLINE_BAR_COUNT);
	for (let i = 0; i < INLINE_BAR_COUNT; i++) {
		const texture = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(seed * 1.35 + i * 1.45) * Math.cos(seed * 0.61 - i * 0.85));
		out[i] = Math.max(0, Math.min(255, Math.round(energy * texture * 255)));
	}
	return out;
}

function fallbackLevels(tick: number): readonly number[] {
	const t = tick * 0.5;
	const out = new Array<number>(INLINE_BAR_COUNT);
	for (let i = 0; i < INLINE_BAR_COUNT; i++) {
		const wave = 0.5 + 0.5 * Math.sin(t + i * 1.15) * Math.cos(t * 0.63 - i * 0.52);
		out[i] = Math.max(0, Math.min(255, Math.round(48 + wave * 207)));
	}
	return out;
}

export function InlineSoundBars({ bars, pulse, loading = false, stopOnHover = false, className }: InlineSoundBarsProps) {
	const liveBars = bars?.length === INLINE_BAR_COUNT ? bars : null;
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (loading || liveBars) return;
		const ms = pulse?.active ? 60 : 110;
		const id = setInterval(() => setTick((n) => (n + 1) % 10_000), ms);
		return () => clearInterval(id);
	}, [loading, liveBars, pulse?.active]);

	const levels = loading
		? ZERO_INLINE_BARS
		: liveBars ?? (pulse?.active ? pulseLevels(pulse.at, pulse.seq, tick) : fallbackLevels(tick));

	return (
		<>
			<svg
				viewBox="0 0 24 24"
				fill="currentColor"
				data-slot="inline-sound-bars"
				data-loading={loading ? "true" : undefined}
				aria-hidden
				className={cn(
					"lucide lucide-audio-lines overflow-visible",
					stopOnHover && "[@media(hover:hover)]:group-hover/audio:hidden",
					className,
				)}
			>
				{levels.map((level, i) => {
					const height = loading ? MIN_H : MIN_H + (level / 255) * (BAR_MAX_H[i] - MIN_H);
					const y = CENTER_Y - height / 2;
					return (
						<rect
							key={i}
							data-level={loading ? 0 : level}
							x={BAR_X[i] - 1}
							y={y}
							width={2}
							height={height}
							rx={1}
							style={loading ? { animationDelay: `${i * 85}ms` } : undefined}
						/>
					);
				})}
			</svg>
			{stopOnHover ? (
				<SquareIcon
					aria-hidden
					className="hidden size-2.5 fill-current [@media(hover:hover)]:group-hover/audio:block"
				/>
			) : null}
		</>
	);
}
