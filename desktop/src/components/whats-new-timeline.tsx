import { cn } from "cn";
import { ArrowUpRightIcon } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useCallback, useMemo, useRef, useState } from "react";
import type { ReleaseTimeline, TimelineAge, TimelineMilestone, TimelinePoint } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const SERIES_COLORS = ["var(--chart-1)", "var(--chart-4)", "var(--merged)", "var(--chart-2)"] as const;
const VB_W = 1000;
const AREA_H = 200;
const SPARK_H = 28;
const DAY_MS = 86_400_000;
const ROLLING_DAYS = 5;
const LANE_TOPS = [28, 52, 74] as const;

const seriesColor = (idx: number) => SERIES_COLORS[idx % SERIES_COLORS.length];

export interface WhatsNewTimelineProps {
	timeline: ReleaseTimeline;
	selectedTag?: string;
	selectedPublishedAt?: string;
	onOpenUrl: (url: string) => void;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function parseIsoDay(iso: string): number {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
	if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	const parsed = Date.parse(iso);
	if (!Number.isFinite(parsed)) return 0;
	const d = new Date(parsed);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function formatIsoDay(ts: number): string {
	return new Date(ts).toISOString().slice(0, 10);
}

const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const COUNT_FMT = new Intl.NumberFormat("en-US");

function formatShortDate(iso: string): string {
	const ts = parseIsoDay(iso);
	return ts ? SHORT_DATE_FMT.format(new Date(ts)) : iso;
}

function formatCount(n: number): string {
	return COUNT_FMT.format(n);
}

function formatCompact(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 10_000) return `${(n / 1_000).toFixed(0)}k`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return String(n);
}

function shortSeriesName(name: string): string {
	const first = name.trim().split(/\s+/)[0];
	return first || name;
}

/** Fritsch-Carlson monotone cubic segments between strictly increasing xs; prevents overshoot outside [0, AREA_H]. */
interface CubicSegment {
	x0: number;
	y0: number;
	cx1: number;
	cy1: number;
	cx2: number;
	cy2: number;
	x1: number;
	y1: number;
}

function monotoneCubicSegments(xs: number[], ys: number[]): CubicSegment[] {
	const n = xs.length;
	if (n < 2) return [];
	const dx: number[] = [];
	const secant: number[] = [];
	for (let i = 0; i < n - 1; i++) {
		const h = Math.max(1e-6, xs[i + 1] - xs[i]);
		dx.push(h);
		secant.push((ys[i + 1] - ys[i]) / h);
	}
	const m = new Array<number>(n).fill(0);
	m[0] = secant[0];
	m[n - 1] = secant[n - 2];
	for (let i = 1; i < n - 1; i++) {
		if (secant[i - 1] * secant[i] <= 0) m[i] = 0;
		else m[i] = (secant[i - 1] + secant[i]) / 2;
	}
	for (let i = 0; i < n - 1; i++) {
		if (secant[i] === 0) {
			m[i] = 0;
			m[i + 1] = 0;
		} else {
			const a = m[i] / secant[i];
			const b = m[i + 1] / secant[i];
			const sq = a * a + b * b;
			if (sq > 9) {
				const tau = 3 / Math.sqrt(sq);
				m[i] = tau * a * secant[i];
				m[i + 1] = tau * b * secant[i];
			}
		}
	}
	const segs: CubicSegment[] = [];
	for (let i = 0; i < n - 1; i++) {
		const h = dx[i];
		segs.push({
			x0: xs[i],
			y0: ys[i],
			cx1: xs[i] + h / 3,
			cy1: clamp(ys[i] + (m[i] * h) / 3, 0, AREA_H),
			cx2: xs[i + 1] - h / 3,
			cy2: clamp(ys[i + 1] - (m[i + 1] * h) / 3, 0, AREA_H),
			x1: xs[i + 1],
			y1: ys[i + 1],
		});
	}
	return segs;
}

const fmtCoord = (n: number) => n.toFixed(2);

function buildBandPath(xs: number[], topYs: number[], botYs: number[]): string {
	const n = xs.length;
	if (n === 0) return "";
	if (n === 1) {
		return `M 0 ${fmtCoord(topYs[0])} L ${VB_W} ${fmtCoord(topYs[0])} L ${VB_W} ${fmtCoord(botYs[0])} L 0 ${fmtCoord(botYs[0])} Z`;
	}
	const topSegs = monotoneCubicSegments(xs, topYs);
	const botSegs = monotoneCubicSegments(xs, botYs);
	const parts: string[] = [`M ${fmtCoord(xs[0])} ${fmtCoord(topYs[0])}`];
	for (const seg of topSegs) {
		parts.push(`C ${fmtCoord(seg.cx1)} ${fmtCoord(seg.cy1)} ${fmtCoord(seg.cx2)} ${fmtCoord(seg.cy2)} ${fmtCoord(seg.x1)} ${fmtCoord(seg.y1)}`);
	}
	parts.push(`L ${fmtCoord(xs[n - 1])} ${fmtCoord(botYs[n - 1])}`);
	for (let i = botSegs.length - 1; i >= 0; i--) {
		const seg = botSegs[i];
		parts.push(`C ${fmtCoord(seg.cx2)} ${fmtCoord(seg.cy2)} ${fmtCoord(seg.cx1)} ${fmtCoord(seg.cy1)} ${fmtCoord(seg.x0)} ${fmtCoord(seg.y0)}`);
	}
	parts.push("Z");
	return parts.join(" ");
}

interface PlacedMilestone {
	milestone: TimelineMilestone;
	x: number;
	lane: number;
	align: "left" | "center" | "right";
}

function layoutMilestones(milestones: TimelineMilestone[], ratioOf: (iso: string) => number): PlacedMilestone[] {
	const sorted = [...milestones]
		.map((milestone) => ({ milestone, x: ratioOf(milestone.date) }))
		.sort((a, b) => a.x - b.x || a.milestone.label.localeCompare(b.milestone.label));

	const laneRight = LANE_TOPS.map(() => -1);
	const placed: PlacedMilestone[] = [];

	for (const item of sorted) {
		const align: PlacedMilestone["align"] = item.x < 0.14 ? "left" : item.x > 0.72 ? "right" : "center";
		const width = clamp(item.milestone.label.length * 0.011 + 0.075, 0.13, 0.28);
		const left = align === "left" ? item.x : align === "right" ? item.x - width : item.x - width / 2;
		const right = left + width;

		const preferredOrder = [0, 1, 2];
		let chosen = preferredOrder[0];
		let found = false;
		for (const lane of preferredOrder) {
			if (left >= laneRight[lane] + 0.025) {
				chosen = lane;
				found = true;
				break;
			}
		}
		if (!found) {
			// Pick the lane that frees up earliest.
			chosen = preferredOrder.reduce((best, lane) => (laneRight[lane] < laneRight[best] ? lane : best), preferredOrder[0]);
		}
		laneRight[chosen] = Math.max(laneRight[chosen], right);
		placed.push({ milestone: item.milestone, x: item.x, lane: chosen, align });
	}
	return placed;
}

interface AgeSegment {
	age: TimelineAge;
	x0: number;
	x1: number;
}

function layoutAges(ages: TimelineAge[], ratioOf: (iso: string) => number): AgeSegment[] {
	if (!ages.length) return [];
	return ages.map((age, idx) => {
		const x0 = idx === 0 ? 0 : ratioOf(age.from);
		const next = ages[idx + 1];
		const x1 = next ? ratioOf(next.from) : 1;
		return { age, x0, x1: Math.max(x0, x1) };
	});
}

function resolveReleaseMark(
	timeline: ReleaseTimeline,
	minTs: number,
	maxTs: number,
	ratioOf: (iso: string) => number,
	selectedTag?: string,
	selectedPublishedAt?: string,
): { tag: string; date: string; ratio: number } | null {
	if (selectedTag) {
		const hit = timeline.releases.find((r) => r.tag === selectedTag);
		if (hit) return { tag: hit.tag, date: hit.date, ratio: ratioOf(hit.date) };
	}
	if (selectedPublishedAt) {
		const parsed = parseIsoDay(selectedPublishedAt);
		if (parsed) {
			const clamped = clamp(parsed, minTs, maxTs);
			const date = formatIsoDay(clamped);
			return { tag: selectedTag ?? date, date, ratio: ratioOf(date) };
		}
	}
	return null;
}

function rollingCommitsFor(point: TimelinePoint, minTs: number): number {
	const dayOffset = Math.max(0, Math.round((parseIsoDay(point.date) - minTs) / DAY_MS));
	const windowDays = Math.min(ROLLING_DAYS, dayOffset + 1);
	return Math.max(point.commits, Math.round(point.velocity * windowDays));
}

export function WhatsNewTimeline({ timeline, selectedTag, selectedPublishedAt, onOpenUrl }: WhatsNewTimelineProps) {
	const stageRef = useRef<HTMLDivElement | null>(null);
	const [scrubIdx, setScrubIdx] = useState<number | null>(null);

	const { minTs, maxTs, pointRatios, bandPaths, maxVelocity, ageSegments, placedMilestones, dateTicks, seriesEntered } = useMemo(() => {
		const fromTs = parseIsoDay(timeline.from) || (timeline.points[0] ? parseIsoDay(timeline.points[0].date) : 0);
		const toTs = parseIsoDay(timeline.to) || (timeline.points[timeline.points.length - 1] ? parseIsoDay(timeline.points[timeline.points.length - 1].date) : fromTs);
		const span = Math.max(DAY_MS, toTs - fromTs);
		const ratioOf = (iso: string) => clamp((parseIsoDay(iso) - fromTs) / span, 0, 1);

		const ratios = timeline.points.map((p, i) =>
			timeline.points.length === 1 ? 0.5 : toTs > fromTs ? ratioOf(p.date) : i / Math.max(1, timeline.points.length - 1),
		);
		const xs = ratios.map((r) => r * VB_W);

		// Build cumulative top/bottom curves per series (series[0] at top, summing to 100%).
		const nPts = timeline.points.length;
		const cum = Array.from({ length: timeline.series.length + 1 }, () => new Array<number>(nPts).fill(0));
		for (let p = 0; p < nPts; p++) {
			let acc = 0;
			for (let s = 0; s < timeline.series.length; s++) {
				acc += timeline.points[p].shares[s] ?? 0;
				cum[s + 1][p] = clamp(acc, 0, 100);
			}
			if (timeline.series.length > 0 && acc > 0) cum[timeline.series.length][p] = 100;
		}
		const paths = timeline.series.map((_, s) =>
			buildBandPath(
				xs,
				cum[s].map((pct) => (pct / 100) * AREA_H),
				cum[s + 1].map((pct) => (pct / 100) * AREA_H),
			),
		);

		let peakVel = 0;
		for (const p of timeline.points) {
			if (p.velocity > peakVel) peakVel = p.velocity;
		}

		const ages = layoutAges(timeline.ages, ratioOf);
		const milestones = layoutMilestones(timeline.milestones, ratioOf);

		const tickCount = toTs - fromTs >= 4 * DAY_MS ? 5 : Math.max(2, Math.round((toTs - fromTs) / DAY_MS) + 1);
		const ticks: string[] = [];
		for (let i = 0; i < tickCount; i++) {
			const ts = fromTs + Math.round(((toTs - fromTs) * i) / Math.max(1, tickCount - 1));
			const label = formatShortDate(formatIsoDay(ts));
			if (ticks[ticks.length - 1] !== label) ticks.push(label);
		}

		const entered = timeline.series.map((_, sIdx) => {
			const first = timeline.points.find((p) => (p.shares[sIdx] ?? 0) > 0);
			return first ? formatShortDate(first.date) : formatShortDate(timeline.from);
		});

		return {
			minTs: fromTs,
			maxTs: toTs,
			pointRatios: ratios,
			bandPaths: paths,
			maxVelocity: Math.max(1, peakVel),
			ageSegments: ages,
			placedMilestones: milestones,
			dateTicks: ticks,
			seriesEntered: entered,
		};
	}, [timeline]);

	const releaseMark = useMemo(() => {
		const span = Math.max(DAY_MS, maxTs - minTs);
		const ratioOf = (iso: string) => clamp((parseIsoDay(iso) - minTs) / span, 0, 1);
		return resolveReleaseMark(timeline, minTs, maxTs, ratioOf, selectedTag, selectedPublishedAt);
	}, [timeline, minTs, maxTs, selectedTag, selectedPublishedAt]);

	const chronologicalMilestones = useMemo(
		() => [...timeline.milestones].sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label)),
		[timeline.milestones],
	);

	const seriesColorByName = useMemo(() => {
		const map = new Map<string, string>();
		timeline.series.forEach((s, idx) => map.set(s.name, seriesColor(idx)));
		return map;
	}, [timeline.series]);

	const pointCount = timeline.points.length;
	const activeIndex = scrubIdx !== null && scrubIdx >= 0 && scrubIdx < pointCount ? scrubIdx : Math.max(0, pointCount - 1);
	const activePoint = timeline.points[activeIndex] ?? null;
	const activeRatio = pointRatios[activeIndex] ?? 1;
	const activeRollingCommits = activePoint ? rollingCommitsFor(activePoint, minTs) : 0;

	const scrubAtClientX = useCallback(
		(clientX: number) => {
			const el = stageRef.current;
			if (!el || pointCount === 0) return;
			const rect = el.getBoundingClientRect();
			if (rect.width <= 0) return;
			const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
			let best = 0;
			let bestDist = Infinity;
			for (let i = 0; i < pointRatios.length; i++) {
				const d = Math.abs(pointRatios[i] - ratio);
				if (d < bestDist) {
					bestDist = d;
					best = i;
				}
			}
			setScrubIdx(best);
		},
		[pointCount, pointRatios],
	);

	const handlePointerMove = useCallback(
		(e: PointerEvent<HTMLDivElement>) => {
			scrubAtClientX(e.clientX);
		},
		[scrubAtClientX],
	);

	const handlePointerDown = useCallback(
		(e: PointerEvent<HTMLDivElement>) => {
			scrubAtClientX(e.clientX);
		},
		[scrubAtClientX],
	);

	const handleScrubKeyDown = useCallback(
		(e: KeyboardEvent<HTMLDivElement>) => {
			if (pointCount === 0) return;
			if (e.key === "ArrowLeft") {
				e.preventDefault();
				setScrubIdx(Math.max(0, activeIndex - 1));
			} else if (e.key === "ArrowRight") {
				e.preventDefault();
				setScrubIdx(Math.min(pointCount - 1, activeIndex + 1));
			} else if (e.key === "Home") {
				e.preventDefault();
				setScrubIdx(0);
			} else if (e.key === "End") {
				e.preventDefault();
				setScrubIdx(pointCount - 1);
			} else if (e.key === "Escape") {
				e.preventDefault();
				setScrubIdx(null);
			}
		},
		[activeIndex, pointCount],
	);

	const activeAriaText = activePoint
		? `${formatShortDate(activePoint.date)}: ${timeline.series.map((s, i) => `${s.name} ${(activePoint.shares[i] ?? 0).toFixed(1)}%`).join(", ")}; ${activeRollingCommits} commits in 5 days`
		: "Timeline";

	const sparkBarWidth = clamp((VB_W / Math.max(1, pointCount)) * 0.56, 6, 22);

	return (
		<div data-slot="whats-new-timeline" className="flex w-full max-w-4xl flex-col gap-3">
			<Card size="sm" className="gap-0 overflow-hidden py-0">
				{ageSegments.length > 0 ? (
					<div className="relative h-7 w-full border-b border-border/60 bg-muted/30" aria-label="Development ages">
						{ageSegments.map((seg, idx) => (
							<div
								key={seg.age.id}
								title={`${seg.age.id} · ${seg.age.label}`}
								style={{ left: `${seg.x0 * 100}%`, width: `${(seg.x1 - seg.x0) * 100}%` }}
								className={cn(
									"absolute inset-y-0 flex items-center gap-1.5 overflow-hidden px-2",
									idx > 0 && "border-l border-dashed border-border/80",
								)}
							>
								<code className="shrink-0 font-mono text-xs font-semibold text-foreground">{seg.age.id}</code>
								<span className="hidden truncate text-xs text-muted-foreground @sm/notab:inline">{seg.age.label}</span>
							</div>
						))}
					</div>
				) : null}

				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border/60 bg-card px-3 py-1.5 text-xs">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						{timeline.series.map((s, idx) => (
							<span key={s.id} className="inline-flex items-center gap-1.5">
								<span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(idx) }} />
								<span className="font-medium text-foreground">{s.name}</span>
								<code className="font-mono text-muted-foreground tabular-nums">{s.share.toFixed(1)}%</code>
							</span>
						))}
					</div>
					{timeline.from && timeline.to ? (
						<code className="hidden shrink-0 font-mono text-muted-foreground tabular-nums @md/notab:inline">
							{formatShortDate(timeline.from)}–{formatShortDate(timeline.to)}
						</code>
					) : null}
				</div>

				<div
					ref={stageRef}
					onPointerMove={handlePointerMove}
					onPointerDown={handlePointerDown}
					onPointerLeave={() => setScrubIdx(null)}
					className="relative select-none"
				>
					<div className="relative h-48 w-full bg-muted/15 @lg/notab:h-56">
						<svg viewBox={`0 0 ${VB_W} ${AREA_H}`} preserveAspectRatio="none" aria-hidden="true" className="block size-full">
							{bandPaths.map((d, idx) => (
								<path
									key={timeline.series[idx].id}
									d={d}
									fill={seriesColor(idx)}
									fillOpacity={0.82}
									stroke="var(--card)"
									strokeOpacity={0.3}
									strokeWidth={1}
									vectorEffect="non-scaling-stroke"
								/>
							))}
							{ageSegments.slice(1).map((seg) => (
								<line
									key={`div-${seg.age.id}`}
									x1={seg.x0 * VB_W}
									y1={0}
									x2={seg.x0 * VB_W}
									y2={AREA_H}
									stroke="var(--foreground)"
									strokeOpacity={0.28}
									strokeDasharray="3 3"
									strokeWidth={1}
									vectorEffect="non-scaling-stroke"
								/>
							))}
							{releaseMark ? (
								<line
									x1={releaseMark.ratio * VB_W}
									y1={0}
									x2={releaseMark.ratio * VB_W}
									y2={AREA_H}
									stroke="var(--foreground)"
									strokeOpacity={0.85}
									strokeWidth={1.5}
									vectorEffect="non-scaling-stroke"
								/>
							) : null}
							{scrubIdx !== null && pointCount > 0 ? (
								<line
									x1={activeRatio * VB_W}
									y1={0}
									x2={activeRatio * VB_W}
									y2={AREA_H}
									stroke="var(--foreground)"
									strokeOpacity={0.55}
									strokeDasharray="2 2"
									strokeWidth={1}
									vectorEffect="non-scaling-stroke"
								/>
							) : null}
						</svg>

						<div
							role="slider"
							tabIndex={0}
							aria-label="Timeline date scrubber"
							aria-valuemin={0}
							aria-valuemax={Math.max(0, pointCount - 1)}
							aria-valuenow={activeIndex}
							aria-valuetext={activeAriaText}
							onKeyDown={handleScrubKeyDown}
							className="absolute inset-0 cursor-crosshair outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
						/>

						{releaseMark ? (
							<div
								style={{ left: `${releaseMark.ratio * 100}%` }}
								className={cn(
									"pointer-events-none absolute top-2 inline-flex items-center gap-1 rounded-md border border-border bg-card/95 px-1.5 py-0.5 font-mono text-xs font-medium text-foreground shadow-xs backdrop-blur-xs",
									releaseMark.ratio < 0.14
										? "translate-x-1"
										: releaseMark.ratio > 0.86
											? "-translate-x-[calc(100%+4px)]"
											: "-translate-x-1/2",
								)}
							>
								<span className="size-1.5 shrink-0 rounded-full bg-foreground" />
								{releaseMark.tag}
							</div>
						) : null}

						{placedMilestones.map((pin) => {
							const { milestone: m, x, lane, align } = pin;
							const dotColor = m.author ? seriesColorByName.get(m.author) : undefined;
							const anchorClass = align === "left" ? "translate-x-0" : align === "right" ? "-translate-x-full" : "-translate-x-1/2";
							const pillClass = cn(
								"absolute inline-flex items-center gap-1 rounded-md border bg-card/90 px-1.5 py-0.5 text-xs leading-tight whitespace-nowrap text-foreground shadow-xs backdrop-blur-xs transition-colors",
								m.featured ? "border-foreground/50 font-medium" : "border-border/80",
								anchorClass,
							);
							const labelClass = m.featured ? "inline" : "hidden @md/notab:inline";
							const title = `${formatShortDate(m.date)} · ${m.label}${m.pr ? ` (PR #${m.pr})` : ""}`;
							const style = { left: `${x * 100}%`, top: `${LANE_TOPS[lane]}%` };
							const content = (
								<>
									<span
										className="size-1.5 shrink-0 rounded-full"
										style={{ backgroundColor: dotColor ?? "var(--foreground)" }}
									/>
									<span className={labelClass}>{m.label}</span>
								</>
							);

							return m.pr ? (
								<button
									key={`${m.date}-${m.label}`}
									type="button"
									title={title}
									aria-label={title}
									style={style}
									onClick={(e) => {
										e.stopPropagation();
										onOpenUrl(`https://github.com/pmndre/pine/pull/${m.pr}`);
									}}
									className={cn(
										pillClass,
										"cursor-pointer outline-none hover:border-foreground/60 hover:bg-card focus-visible:ring-2 focus-visible:ring-ring",
									)}
								>
									{content}
								</button>
							) : (
								<span key={`${m.date}-${m.label}`} title={title} style={style} className={cn(pillClass, "pointer-events-none")}>
									{content}
								</span>
							);
						})}
					</div>

					<div className="relative h-7 w-full border-t border-border/50 bg-muted/20">
						<svg viewBox={`0 0 ${VB_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true" className="block size-full">
							{timeline.points.map((p, idx) => {
								const h = p.velocity > 0 ? Math.max(2, (p.velocity / maxVelocity) * (SPARK_H - 4)) : 0;
								const cx = pointRatios[idx] * VB_W;
								const x = clamp(cx - sparkBarWidth / 2, 0, VB_W - sparkBarWidth);
								return (
									<rect
										key={p.date}
										x={x}
										y={SPARK_H - h}
										width={sparkBarWidth}
										height={h}
										fill="var(--foreground)"
										fillOpacity={idx === activeIndex ? 0.65 : 0.22}
									/>
								);
							})}
							{releaseMark ? (
								<line
									x1={releaseMark.ratio * VB_W}
									y1={0}
									x2={releaseMark.ratio * VB_W}
									y2={SPARK_H}
									stroke="var(--foreground)"
									strokeOpacity={0.75}
									strokeWidth={1.5}
									vectorEffect="non-scaling-stroke"
								/>
							) : null}
							{scrubIdx !== null && pointCount > 0 ? (
								<line
									x1={activeRatio * VB_W}
									y1={0}
									x2={activeRatio * VB_W}
									y2={SPARK_H}
									stroke="var(--foreground)"
									strokeOpacity={0.55}
									strokeDasharray="2 2"
									strokeWidth={1}
									vectorEffect="non-scaling-stroke"
								/>
							) : null}
						</svg>
					</div>

					{dateTicks.length > 0 ? (
						<div className="flex items-center justify-between border-t border-border/40 bg-card px-3 py-1 font-mono text-xs text-muted-foreground tabular-nums">
							{dateTicks.map((label, idx) => {
								const isEdge = idx === 0 || idx === dateTicks.length - 1;
								return (
									<span key={`${idx}-${label}`} className={cn(!isEdge && "hidden @sm/notab:inline")}>
										{label}
									</span>
								);
							})}
						</div>
					) : null}
				</div>

				<div
					data-slot="timeline-scrubber-footer"
					className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 bg-muted/30 px-3 py-2 text-xs tabular-nums @md/notab:h-9 @md/notab:min-h-0 @md/notab:flex-nowrap"
				>
					<div className="flex min-w-0 items-center gap-3 overflow-hidden">
						<code className="w-14 shrink-0 font-mono font-medium text-foreground">
							{activePoint ? formatShortDate(activePoint.date) : "—"}
						</code>
						<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 @md/notab:flex-nowrap">
							{timeline.series.map((s, idx) => (
								<span key={s.id} className="inline-flex shrink-0 items-center gap-1.5">
									<span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(idx) }} />
									<span className="hidden text-muted-foreground @sm/notab:inline">{shortSeriesName(s.name)}</span>
									<code className="inline-block w-11 text-right font-mono text-foreground">
										{(activePoint?.shares[idx] ?? 0).toFixed(1)}%
									</code>
								</span>
							))}
						</div>
					</div>
					<code className="shrink-0 text-right font-mono text-muted-foreground">
						{formatCount(activeRollingCommits)} commits · 5d
					</code>
				</div>
			</Card>

			<Card size="sm" className="gap-0 overflow-hidden py-0">
				<Tabs defaultValue="scoreboard" className="gap-0">
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
						<TabsList aria-label="Timeline details">
							<TabsTrigger value="scoreboard">Scoreboard</TabsTrigger>
							<TabsTrigger value="modules">Modules</TabsTrigger>
							<TabsTrigger value="milestones">Milestones</TabsTrigger>
						</TabsList>
						<code className="font-mono text-xs text-muted-foreground tabular-nums">
							{timeline.totals.days}d · {formatCount(timeline.totals.commits)} commits
						</code>
					</div>

					<TabsContent value="scoreboard">
						<div className="hidden @lg/notab:block">
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead className="pl-3">Contributor</TableHead>
										<TableHead className="text-right">Commits</TableHead>
										<TableHead className="text-right">Lines</TableHead>
										<TableHead>Entered</TableHead>
										<TableHead className="pr-3">Focus</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{timeline.series.map((s, idx) => (
										<TableRow key={s.id}>
											<TableCell className="pl-3 font-medium">
												<span className="inline-flex items-center gap-2">
													<span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(idx) }} />
													<span>{s.name}</span>
													{s.contributors ? <Badge variant="secondary">{s.contributors}</Badge> : null}
												</span>
											</TableCell>
											<TableCell className="text-right tabular-nums">
												<span className="font-medium text-foreground">{formatCount(s.commits)}</span>{" "}
												<code className="font-mono text-xs text-muted-foreground">{s.share.toFixed(1)}%</code>
											</TableCell>
											<TableCell className="text-right font-mono text-xs tabular-nums">
												<span className="text-foreground">+{formatCompact(s.added)}</span>{" "}
												<span className="text-muted-foreground">-{formatCompact(s.deleted)}</span>
											</TableCell>
											<TableCell className="font-mono text-xs text-muted-foreground tabular-nums">{seriesEntered[idx]}</TableCell>
											<TableCell className="pr-3 whitespace-normal text-xs text-muted-foreground">{s.focus ?? "—"}</TableCell>
										</TableRow>
									))}
								</TableBody>
								<TableFooter>
									<TableRow>
										<TableCell className="pl-3 font-medium">Total</TableCell>
										<TableCell className="text-right font-mono text-xs tabular-nums">{formatCount(timeline.totals.commits)}</TableCell>
										<TableCell className="text-right font-mono text-xs tabular-nums">
											+{formatCompact(timeline.totals.added)} -{formatCompact(timeline.totals.deleted)}
										</TableCell>
										<TableCell className="font-mono text-xs text-muted-foreground tabular-nums">{formatShortDate(timeline.from)}</TableCell>
										<TableCell className="pr-3 text-xs text-muted-foreground">
											{formatCount(timeline.totals.adrs)} ADRs · {formatCount(timeline.totals.releases)} releases ·{" "}
											{formatCount(timeline.totals.contributors)} contributors
										</TableCell>
									</TableRow>
								</TableFooter>
							</Table>
						</div>

						<div className="flex flex-col divide-y divide-border/60 @lg/notab:hidden">
							{timeline.series.map((s, idx) => (
								<div key={s.id} className="flex flex-col gap-1 px-3 py-2.5">
									<div className="flex items-center justify-between gap-2">
										<span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
											<span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(idx) }} />
											<span className="truncate">{s.name}</span>
											{s.contributors ? <Badge variant="secondary">{s.contributors}</Badge> : null}
										</span>
										<span className="shrink-0 text-xs tabular-nums">
											<span className="font-medium text-foreground">{formatCount(s.commits)}</span>{" "}
											<code className="font-mono text-muted-foreground">{s.share.toFixed(1)}%</code>
										</span>
									</div>
									<div className="flex items-center justify-between gap-2 font-mono text-xs text-muted-foreground tabular-nums">
										<span>
											+{formatCompact(s.added)} / -{formatCompact(s.deleted)}
										</span>
										<span>Entered {seriesEntered[idx]}</span>
									</div>
									{s.focus ? <p className="text-xs text-muted-foreground">{s.focus}</p> : null}
								</div>
							))}
							<div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums">
								<span>
									{formatCount(timeline.totals.adrs)} ADRs · {formatCount(timeline.totals.releases)} releases
								</span>
								<span>
									+{formatCompact(timeline.totals.added)} / -{formatCompact(timeline.totals.deleted)}
								</span>
							</div>
						</div>
					</TabsContent>

					<TabsContent value="modules" className="p-3">
						{timeline.modules.length > 0 ? (
							<div className="flex flex-col gap-3">
								{timeline.modules.map((mod) => (
									<div key={mod.name} className="flex flex-col gap-1.5">
										<div className="flex items-baseline justify-between gap-2">
											<span className="truncate text-xs font-medium text-foreground">{mod.name}</span>
											<code className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
												+{formatCompact(mod.added)} lines
											</code>
										</div>
										<div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
											{mod.shares.map((share, idx) =>
												share > 0 ? (
													<div
														key={timeline.series[idx]?.id ?? idx}
														style={{ width: `${share}%`, backgroundColor: seriesColor(idx) }}
														title={`${timeline.series[idx]?.name ?? `Series ${idx + 1}`}: ${share}%`}
														className="h-full transition-all"
													/>
												) : null,
											)}
										</div>
										<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
											{mod.shares.map((share, idx) =>
												share > 0 && timeline.series[idx] ? (
													<span key={timeline.series[idx].id} className="inline-flex items-center gap-1">
														<span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(idx) }} />
														<span>{shortSeriesName(timeline.series[idx].name)}</span>
														<code className="font-mono">{share}%</code>
													</span>
												) : null,
											)}
										</div>
									</div>
								))}
							</div>
						) : (
							<p className="text-xs text-muted-foreground">No module statistics available.</p>
						)}
					</TabsContent>

					<TabsContent value="milestones" className="p-3">
						{chronologicalMilestones.length > 0 ? (
							<ItemGroup className="gap-1.5">
								{chronologicalMilestones.map((m) => {
									const dotColor = m.author ? seriesColorByName.get(m.author) : undefined;
									const body = (
										<>
											<code className="w-14 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
												{formatShortDate(m.date)}
											</code>
											<ItemContent className="min-w-0">
												<ItemTitle className="line-clamp-none w-full text-left">
													<span>{m.label}</span>
												</ItemTitle>
												{m.author ? (
													<ItemDescription className="inline-flex items-center gap-1.5">
														{dotColor ? <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: dotColor }} /> : null}
														<span>{m.author}</span>
													</ItemDescription>
												) : null}
											</ItemContent>
											{m.pr ? (
												<ItemActions>
													<Badge variant="secondary">
														<code className="font-mono text-muted-foreground">#{m.pr}</code>
													</Badge>
													<ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
												</ItemActions>
											) : null}
										</>
									);

									return m.pr ? (
										<Item
											key={`${m.date}-${m.label}`}
											variant="outline"
											size="xs"
											className="cursor-pointer bg-card hover:bg-muted/50"
											render={<button type="button" onClick={() => onOpenUrl(`https://github.com/pmndre/pine/pull/${m.pr}`)} />}
										>
											{body}
										</Item>
									) : (
										<Item key={`${m.date}-${m.label}`} variant="outline" size="xs" className="bg-card">
											{body}
										</Item>
									);
								})}
							</ItemGroup>
						) : (
							<p className="text-xs text-muted-foreground">No milestones recorded yet.</p>
						)}
					</TabsContent>
				</Tabs>
			</Card>
		</div>
	);
}
