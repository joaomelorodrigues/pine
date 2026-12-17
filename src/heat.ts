/**
 * Recency-weighted active time ("heat") for conversations.
 *
 * Uses one physical unit (time) and one scale-free power-law kernel `1 / sqrt(1 + age / tau)`
 * integrated over the union of active intervals, with `tau` self-calibrated from the owner's own
 * median inter-turn gap (so there are no arbitrary half-life or weight constants).
 *
 * Autonomous conversations the owner never prompted only accumulate heat from actual tab focus
 * time, so background watchers/schedules do not jump above conversations the owner is working on.
 */

export interface Interval {
	started: number;
	ended: number;
}

export interface HeatTask {
	kind: string;
	depth: number;
	status: string;
	created: number;
	started?: number;
	finished?: number;
}

/** Merges overlapping or adjacent positive-duration intervals into disjoint sorted spans. */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
	const valid = intervals
		.filter((i) => Number.isFinite(i.started) && Number.isFinite(i.ended) && i.ended > i.started)
		.sort((a, b) => a.started - b.started || a.ended - b.ended);
	if (!valid.length) return [];
	const out: Interval[] = [{ started: valid[0].started, ended: valid[0].ended }];
	for (let i = 1; i < valid.length; i++) {
		const cur = out[out.length - 1];
		const next = valid[i];
		if (next.started <= cur.ended) {
			if (next.ended > cur.ended) cur.ended = next.ended;
		} else {
			out.push({ started: next.started, ended: next.ended });
		}
	}
	return out;
}

/** Median of strictly positive consecutive gaps between timestamps, or `undefined` when fewer than two distinct points exist. */
export function medianGap(timestamps: readonly number[]): number | undefined {
	const sorted = timestamps.filter(Number.isFinite).sort((a, b) => a - b);
	const gaps: number[] = [];
	for (let i = 1; i < sorted.length; i++) {
		const d = sorted[i] - sorted[i - 1];
		if (d > 0) gaps.push(d);
	}
	if (!gaps.length) return undefined;
	gaps.sort((a, b) => a - b);
	const mid = gaps.length >> 1;
	return gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

/**
 * Self-calibrates the power-law time scale `tau` from the owner's own activity cadence across all agents.
 * Prefers owner prompt cadence (immune to rapid tab-switching jitter), falling back to tab focus cadence,
 * then the span since the oldest recorded event. Always returns a finite value `>= 1`.
 */
export function calibrateTau(promptTimes: readonly number[], attentionStarts: readonly number[], now: number): number {
	const fromPrompts = medianGap(promptTimes);
	if (fromPrompts !== undefined) return Math.max(1, fromPrompts);
	const fromAttention = medianGap(attentionStarts);
	if (fromAttention !== undefined) return Math.max(1, fromAttention);
	let oldest = Number.POSITIVE_INFINITY;
	for (const t of promptTimes) if (Number.isFinite(t) && t < oldest) oldest = t;
	for (const t of attentionStarts) if (Number.isFinite(t) && t < oldest) oldest = t;
	return Number.isFinite(oldest) && now > oldest ? Math.max(1, now - oldest) : 1;
}

/**
 * Integrates `1 / sqrt(1 + age / tau)` over the union of `intervals` clamped to `<= now`.
 * Uses the conjugate form `2 * duration / (sqrt(1 + ageStart / tau) + sqrt(1 + ageEnd / tau))`
 * to avoid catastrophic cancellation on short historical spans.
 */
export function integrateHeat(intervals: readonly Interval[], now: number, tau: number): number {
	const scale = Number.isFinite(tau) && tau > 0 ? tau : 1;
	let total = 0;
	for (const span of mergeIntervals(intervals)) {
		if (span.started >= now) continue;
		const e = Math.min(span.ended, now);
		const duration = e - span.started;
		if (duration <= 0) continue;
		const ageStart = now - span.started;
		const ageEnd = now - e;
		total += (2 * duration) / (Math.sqrt(1 + ageStart / scale) + Math.sqrt(1 + ageEnd / scale));
	}
	return total;
}

/**
 * Computes a single conversation's heat at `now` under the shared timescale `tau`.
 *
 * - Owner tab focus spans always count.
 * - Task execution spans join the interval union only when the owner has prompted this conversation
 *   (`kind === "prompt"` at top level), so autonomous background runs stay cold unless the owner
 *   spends tab time on them or prompts them.
 */
export function conversationHeat(attention: readonly Interval[], tasks: readonly HeatTask[], now: number, tau: number): number {
	const engagedByPrompt = tasks.some((t) => t.kind === "prompt" && t.depth === 0);
	const spans: Interval[] = [];
	for (const a of attention) spans.push(a);
	if (engagedByPrompt) {
		for (const t of tasks) {
			const start = t.started ?? t.created;
			const end = t.status === "running" || t.status === "pending"
				? Math.max(now, start + 1)
				: Math.max(t.finished ?? start, start + 1);
			spans.push({ started: start, ended: end });
		}
	}
	return integrateHeat(spans, now, tau);
}
