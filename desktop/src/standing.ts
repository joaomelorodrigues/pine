/** What a conversation, a group or an agent calls for (`standing` in model.ts); `StatusMark` draws it. */
export type Standing = "waits" | "working" | "queued" | "failed" | "unread";

/** Full status counts behind any tile or agent avatar (attention counts + live work counts). */
export interface TileStatus {
	waits: number;
	failed: number;
	unread: number;
	working: number;
	queued: number;
}

export const EMPTY_TILE_STATUS: TileStatus = { waits: 0, failed: 0, unread: 0, working: 0, queued: 0 };

/** Derives a single-state `TileStatus` from a bare `Standing` when only one standing is known. */
export function tileStatusOf(standing?: Standing): TileStatus {
	if (!standing) return EMPTY_TILE_STATUS;
	return { ...EMPTY_TILE_STATUS, [standing]: 1 };
}

/** How much each calls for: the owner waited for first (`!`), then a run that failed, a new answer, work under way, queued for a slot. */
export const STANDING_WEIGHT: Record<Standing, number> = { waits: 5, failed: 4, unread: 3, working: 2, queued: 1 };

/** The weightiest of several, or none where nothing calls for anything. */
export function mostStanding(all: Array<Standing | undefined>): Standing | undefined {
	return all.reduce((most, x) => (x && (!most || STANDING_WEIGHT[x] > STANDING_WEIGHT[most]) ? x : most), undefined);
}

/** A few words for each, after an agent's name: "scout working". */
export const STANDING_WORD: Record<Standing, string> = { waits: "needs you", working: "working", queued: "queued", failed: "failed", unread: "new answer" };

/** Human-readable breakdown of every active state for tooltips and aria-labels (e.g. "1 needs you · 1 failed · 2 new answers · 1 working"). */
export function tileStatusSummary(status: TileStatus): string {
	const parts: string[] = [];
	if (status.waits > 0) parts.push(`${status.waits} ${STANDING_WORD.waits}`);
	if (status.failed > 0) parts.push(`${status.failed} ${STANDING_WORD.failed}`);
	if (status.unread > 0) parts.push(`${status.unread} ${status.unread === 1 ? "new answer" : "new answers"}`);
	if (status.working > 0) parts.push(`${status.working} ${STANDING_WORD.working}`);
	if (status.queued > 0) parts.push(`${status.queued} ${STANDING_WORD.queued}`);
	return parts.join(" · ");
}

/** Whether a background command counts as active work: any finite command (not listening on a port), or any background command while a step is in progress. A parked server listening on a port with no open step stays quiet. */
export function isWorkingBackground(job: { ports?: readonly number[] }, hasStepInProgress: boolean): boolean {
	return hasStepInProgress || !job.ports?.length;
}
