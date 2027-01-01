import { CheckCheckIcon, PencilIcon, TerminalIcon } from "lucide-react";
import { type ComponentProps, useCallback, useEffect, useState } from "react";
import { AvatarBadge, AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { pulseDelay } from "@/lib/pulse";
import { cn } from "@/lib/utils";
import { activityLayout } from "@/lenses";
import { type Standing, STANDING_WEIGHT, STANDING_WORD, type TileStatus, tileStatusOf, tileStatusSummary } from "@/standing";
import { plural } from "@/text";

export type CallingAgent = { agent: { id: string; color?: string; main?: boolean }; standing: Standing; status?: TileStatus };

// Reserve the popover insets, header and gap before capping the scrolling grid.
const ACTIVITY_LIST_CLASS = cn(SCROLL_LIST_CLASS, "*:data-[slot=scroll-area-viewport]:max-h-[min(18rem,var(--available-height)-3.5rem)]");

/** Subtle entrance when an agent scrolls out of sight and pops into the top-bar status strip. */
const ACTIVITY_ENTER = "animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none";

/** Stack order so earlier (higher-priority) avatars and their status badges stay unobstructed above later ones. */
const STACK_Z = ["z-40", "z-30", "z-20", "z-10"] as const;

/** Semantic text color for a standing label inside the activity popover grid. */
const STANDING_TEXT: Record<Standing, string> = {
	waits: "text-warn-ink",
	failed: "text-destructive",
	unread: "text-primary",
	working: "text-muted-foreground",
	queued: "text-muted-foreground",
	draft: "text-info",
	background: "text-add",
};

type AttentionItem = { kind: "waits" | "failed" | "unread"; text: string };

const ATTENTION_TONE: Record<AttentionItem["kind"], string> = {
	waits: "bg-warn text-on-warn",
	failed: "bg-destructive text-destructive-foreground",
	unread: "bg-primary text-primary-foreground",
};

function attentionItems(status: TileStatus): AttentionItem[] {
	const out: AttentionItem[] = [];
	const cap = (n: number) => (n > 9 ? "9+" : String(n));
	if (status.waits > 0) out.push({ kind: "waits", text: status.waits > 1 ? `!${cap(status.waits)}` : "!" });
	if (status.failed > 0) out.push({ kind: "failed", text: status.failed > 1 ? `×${cap(status.failed)}` : "×" });
	if (status.unread > 0) out.push({ kind: "unread", text: cap(status.unread) });
	return out;
}

/**
 * Unified three-corner status badges for every avatar/tile that carries live status (Favorites Rail, top-bar ActivityRow,
 * AgentPicker rows, Sidebar agent headers, and Dock Tabs):
 * - Top-right: cycling attention ticker (`waits` amber `!`, `failed` rose-red `×`, `unread` mint count).
 *   Static when a single attention type is active; smoothly cycles through all active types when mixed (pauses on hover).
 * - Bottom-right: live work dot (`working` stepped pulsing grey, `queued` steady muted), always independent of top-right.
 * - Bottom-left: unsent owner draft (`draft` sky-blue pencil badge at `default`/`sm`, crisp dot at `xs`), orthogonal to agent status.
 */
export function TileBadges({
	status,
	size = "sm",
	ringClass = "ring-background",
}: {
	status: TileStatus;
	size?: "xs" | "sm" | "default";
	ringClass?: string;
}) {
	const [animationDelay] = useState(() => pulseDelay());
	const items = attentionItems(status);
	const work: "working" | "queued" | undefined = status.working > 0 ? "working" : status.queued > 0 ? "queued" : undefined;
	const hasDraft = status.draft > 0;
	// All other status dots take preference over a background command.
	const hasBackgroundOnly = status.background > 0 && items.length === 0 && !work && !hasDraft;
	const xs = size === "xs";
	const sm = size === "sm";

	return (
		<>
			{items.length > 0 ? (
				<>
					{items.length > 1 ? (
						<span
							aria-hidden
							className={cn(
								"pointer-events-none absolute z-10 rounded-full bg-faint/55",
								xs ? "-top-[4.5px] -right-[1.5px] size-2.5" : sm ? "-top-[5.5px] -right-[2.5px] size-3" : "-top-[7px] -right-[3px] size-3.5",
							)}
						/>
					) : null}
					<span
						data-slot="tile-attention"
						data-standing={items[0].kind}
						data-waiting={items[0].kind === "waits" ? "" : undefined}
						className={cn(
							"pointer-events-none absolute z-20 overflow-hidden rounded-full ring-2 select-none",
							ringClass,
							xs
								? "-top-[3px] -right-[3px] h-[12px] min-w-[12px]"
								: sm
									? "-top-1 -right-1 h-[14px] min-w-[14px]"
									: "-top-[5px] -right-[5px] h-[16px] min-w-[16px]",
						)}
					>
						<span
							className={cn(
								"flex flex-col",
								items.length === 2 && "animate-badge-tick-2 motion-reduce:animate-none group-hover/tile:[animation-play-state:paused]",
								items.length === 3 && "animate-badge-tick-3 motion-reduce:animate-none group-hover/tile:[animation-play-state:paused]",
							)}
						>
							{(items.length > 1 ? [...items, items[0]] : items).map((item, idx) => (
								<span
									key={`${item.kind}-${idx}`}
									className={cn(
										"flex shrink-0 items-center justify-center font-bold tabular-nums",
										ATTENTION_TONE[item.kind],
										xs
											? "h-[12px] min-w-[12px] px-[2.5px] text-[7.5px] leading-[12px]"
											: sm
												? "h-[14px] min-w-[14px] px-[3px] text-[8.5px] leading-[14px]"
												: "h-[16px] min-w-[16px] px-1 text-[9.5px] leading-[16px]",
									)}
								>
									{item.text}
								</span>
							))}
						</span>
					</span>
				</>
			) : null}
			{work ? (
				<span
					data-slot="tile-work"
					data-standing={work}
					style={work === "working" ? { animationDelay } : undefined}
					className={cn(
						"pointer-events-none absolute z-20 rounded-full ring-2 select-none",
						ringClass,
						xs ? "-right-px -bottom-px size-[7px]" : sm ? "-right-px -bottom-px size-2" : "-right-0.5 -bottom-0.5 size-2.5",
						work === "working"
							? "animate-pulse bg-muted-foreground [animation-timing-function:steps(4,jump-none)]"
							: "bg-faint",
					)}
				/>
			) : null}
			{hasDraft ? (
				<span
					data-slot="tile-draft"
					data-standing="draft"
					aria-hidden
					className={cn(
						"pointer-events-none absolute z-20 flex items-center justify-center rounded-full bg-info text-on-info ring-2 select-none",
						ringClass,
						xs ? "-bottom-px -left-px size-[7px]" : sm ? "-bottom-[3px] -left-[3px] size-[13px]" : "-bottom-1 -left-1 size-[15px]",
					)}
				>
					{!xs ? <PencilIcon className={cn(sm ? "size-2!" : "size-[9px]!", "stroke-[2.6]")} /> : null}
				</span>
			) : null}
			{hasBackgroundOnly ? (
				<span
					data-slot="tile-background"
					data-standing="background"
					aria-hidden
					className={cn(
						"pointer-events-none absolute z-20 flex items-center justify-center rounded-full bg-secondary text-add ring-2 select-none",
						ringClass,
						xs ? "-right-[3px] -bottom-[3px] size-[11px]" : sm ? "-right-[3px] -bottom-[3px] size-[13px]" : "-right-1 -bottom-1 size-[15px]",
					)}
				>
					<TerminalIcon className={cn(xs ? "size-[7px]!" : sm ? "size-2!" : "size-[9px]!", "stroke-[2.6]")} />
				</span>
			) : null}
		</>
	);
}

/** Single-standing convenience wrapper over `TileBadges` (kept for callers that only hold one `Standing`). */
export function StandingBadge({ standing, size = "sm", className }: { standing: Standing; size?: "sm" | "default"; className?: string }) {
	const [animationDelay] = useState(() => pulseDelay());
	if (standing === "waits" || standing === "failed") {
		return (
			<AvatarBadge
				data-standing={standing}
				className={cn(
					standing === "waits" ? "bg-warn text-on-warn" : "bg-destructive text-destructive-foreground",
					"font-bold leading-none",
					size === "sm"
						? "group-data-[size=sm]/avatar:size-3 text-[9px]"
						: "group-data-[size=default]/avatar:size-3.5 text-[10px]",
					className,
				)}
			>
				{standing === "waits" ? "!" : "×"}
			</AvatarBadge>
		);
	}
	if (standing === "unread") {
		return <AvatarBadge data-standing={standing} className={cn("bg-primary", className)} />;
	}
	if (standing === "working") {
		return (
			<AvatarBadge
				data-standing={standing}
				style={{ animationDelay }}
				className={cn(
					"animate-pulse bg-muted-foreground [animation-timing-function:steps(4,jump-none)]",
					className,
				)}
			/>
		);
	}
	if (standing === "draft") {
		return <AvatarBadge data-standing={standing} className={cn("bg-info text-on-info", className)} />;
	}
	if (standing === "background") {
		return (
			<AvatarBadge data-standing={standing} className={cn("bg-secondary text-add", className)}>
				<TerminalIcon className="size-2! stroke-[2.6]" />
			</AvatarBadge>
		);
	}
	return <AvatarBadge data-standing={standing} className={cn("bg-faint", className)} />;
}

function callingLabel(c: CallingAgent): string {
	const detail = c.status ? tileStatusSummary(c.status) : STANDING_WORD[c.standing];
	return `${c.agent.id} · ${detail || STANDING_WORD[c.standing]}`;
}

/** Short summary of calling agents by standing priority (`! > failed > unread > working > queued`) for tooltips and aria-labels. */
function activitySummary(sorted: CallingAgent[]): string {
	const counts = new Map<Standing, number>();
	for (const c of sorted) counts.set(c.standing, (counts.get(c.standing) ?? 0) + 1);
	const parts = [...counts.entries()].map(([s, n]) => `${n} ${STANDING_WORD[s]}`);
	return `${plural(sorted.length, "active agent")} · ${parts.join(", ")}`;
}

/**
 * The agents that call for something, sitting borderless beside the top-bar agent picker, the highest priority first
 * (`waits` `!` > `failed` `×` > `unread` green > `working` grey > `queued`). Adapts to `availableWidth`:
 *
 * - Wide enough for all icons unstacked: spaced side by side (`gap-1`), each directly clickable, no popover.
 * - Narrower, all fit stacked (no `+N`): overlapping `AvatarGroup` with higher priority on top, each still directly
 *   clickable on hover/focus, no popover.
 * - Overflow (`+N`): stacked preview + `+N` ghost trigger that opens the Activity grid popover showing every active agent.
 */
export function ActivityRow({
	calling,
	onOpen,
	onClearUnread,
	availableWidth,
	align = "end",
	sidebarHint,
	className,
	noDrag,
}: {
	calling: CallingAgent[];
	onOpen: (id: string) => void;
	onClearUnread?: () => void;
	availableWidth?: number;
	align?: "start" | "end";
	sidebarHint?: "outside" | "below";
	className?: string;
	noDrag?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [size, setSize] = useState<{ width: number; height: number }>();
	const measureHint = useCallback((el: HTMLDivElement | null) => {
		setSize(el ? { width: el.offsetWidth, height: el.offsetHeight } : undefined);
	}, []);
	const sorted = [...calling].sort((a, b) => STANDING_WEIGHT[b.standing] - STANDING_WEIGHT[a.standing]);
	const layout = activityLayout(sorted.length, availableWidth);
	const shown = sorted.slice(0, layout.visible);
	const left = layout.overflow;

	// Close the overflow popover whenever activity drops back out of `+N` mode so it does not re-open later.
	useEffect(() => {
		if (left === 0 && open) setOpen(false);
	}, [left, open]);

	if (!calling.length) return null;

	const dragClass = noDrag ? "[-webkit-app-region:no-drag]" : undefined;

	// A single hint can sit between the window buttons and the 32px trigger if it fits in two lines.
	const beside = sorted.length === 1 && size && size.height <= 44 && size.width + 4 + 32 <= (availableWidth ?? 0);
	const passClicks = sidebarHint === "below" && !beside;
	const hint = (trailing = 0): ComponentProps<typeof TooltipContent> => {
		if (!sidebarHint) return { side: "bottom" };
		if (beside) return { side: "left" };
		// A Mac sheet leaves a quarter of the window free past Hide (2px gap, 28px button and 8px inset).
		if (sidebarHint === "outside" && (sorted.length > 1 || size)) {
			return { side: "right", sideOffset: trailing + 38, style: { maxWidth: "min(20rem, 25vw - 6px)" } };
		}
		// Otherwise skip the toolbar and let clicks reach the list.
		return { side: "bottom", sideOffset: 48 };
	};

	// Single active agent: 32px icon button aligned directly over the `+` button in the toolbar below.
	if (sorted.length === 1) {
		const item = sorted[0];
		const { agent, standing, status } = item;
		const label = callingLabel(item);
		return (
			<HoverTooltip disableHoverablePopup={passClicks}>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="icon"
							data-slot="activity-row"
							data-activity-layout="unstacked"
							data-standing={standing}
							aria-label={label}
							className={cn("group/tile shrink-0", ACTIVITY_ENTER, dragClass, className)}
							onClick={() => onOpen(agent.id)}
						/>
					}
				>
					<span data-activity={agent.id} data-standing={standing} className="inline-flex">
						<AgentAvatar agent={agent} size="sm">
							<TileBadges status={status ?? tileStatusOf(standing)} size="sm" />
						</AgentAvatar>
					</span>
				</TooltipTrigger>
				<TooltipContent key={label} ref={sidebarHint ? measureHint : undefined} {...hint()}>{label}</TooltipContent>
			</HoverTooltip>
		);
	}

	// All active agents fit (either unstacked with breathing room, or stacked without `+N`): borderless and directly clickable, no popover.
	if (left === 0) {
		const stacked = layout.mode === "stacked";
		const avatarHint = (i: number) => hint(4 + (shown.length - i - 1) * (stacked ? 18 : 28));
		return (
			<div
				data-slot="activity-row"
				data-activity-layout={layout.mode}
				data-standing={sorted[0].standing}
				className={cn("inline-flex h-8 shrink-0 items-center px-1", dragClass, className)}
			>
				{stacked ? (
					<AvatarGroup className="isolate -space-x-1.5">
						{shown.map((item, i) => {
							const { agent, standing, status } = item;
							const label = callingLabel(item);
							return (
								<HoverTooltip key={agent.id} disableHoverablePopup={passClicks}>
									<TooltipTrigger
										render={
											<button
												type="button"
												data-activity={agent.id}
												data-standing={standing}
												aria-label={label}
												className={cn(
													"group/tile relative rounded-[6px] outline-none transition-transform hover:z-50 hover:scale-105 focus-visible:z-50 focus-visible:ring-1 focus-visible:ring-ring",
													ACTIVITY_ENTER,
													STACK_Z[i] ?? "z-10",
												)}
												onClick={() => onOpen(agent.id)}
											/>
										}
									>
										<AgentAvatar agent={agent} size="sm">
											<TileBadges status={status ?? tileStatusOf(standing)} size="sm" />
										</AgentAvatar>
									</TooltipTrigger>
									<TooltipContent {...avatarHint(i)}>{label}</TooltipContent>
								</HoverTooltip>
							);
						})}
					</AvatarGroup>
				) : (
					<div className="flex items-center gap-1">
						{shown.map((item, i) => {
							const { agent, standing, status } = item;
							const label = callingLabel(item);
							return (
								<HoverTooltip key={agent.id} disableHoverablePopup={passClicks}>
									<TooltipTrigger
										render={
											<button
												type="button"
												data-activity={agent.id}
												data-standing={standing}
												aria-label={label}
												className={cn("group/tile rounded-[6px] outline-none transition-transform hover:scale-105 focus-visible:ring-1 focus-visible:ring-ring", ACTIVITY_ENTER)}
												onClick={() => onOpen(agent.id)}
											/>
										}
									>
										<AgentAvatar agent={agent} size="sm">
											<TileBadges status={status ?? tileStatusOf(standing)} size="sm" />
										</AgentAvatar>
									</TooltipTrigger>
									<TooltipContent {...avatarHint(i)}>{label}</TooltipContent>
								</HoverTooltip>
							);
						})}
					</div>
				)}
			</div>
		);
	}

	// Overflow (`+N` mode): stacked preview + `+N` trigger opening the full Activity grid popover.
	const summary = activitySummary(sorted);
	const unreadCount = sorted.reduce((n, c) => n + (c.status ? c.status.unread : c.standing === "unread" ? 1 : 0), 0);
	return (
		// Modal so Base UI's portal backdrop covers window drag regions and iframes, letting any click outside close it.
		<Popover modal open={open} onOpenChange={setOpen}>
			<HoverTooltip disabled={open} disableHoverablePopup={passClicks}>
				<TooltipTrigger
					render={
						<PopoverTrigger
							render={
								<Button
									variant="ghost"
									data-slot="activity-row"
									data-activity-layout="overflow"
									data-activity-more={left}
									data-standing={sorted[0].standing}
									aria-label={`${summary}. Open activity`}
									className={cn("group/tile h-8 shrink-0 px-1", ACTIVITY_ENTER, dragClass, className)}
								/>
							}
						/>
					}
				>
					<AvatarGroup className="isolate -space-x-1.5">
						{shown.map(({ agent, standing, status }, i) => (
							<span key={agent.id} data-activity={agent.id} data-standing={standing} className={cn("relative inline-flex", STACK_Z[i] ?? "z-10")}>
								<AgentAvatar agent={agent} size="sm">
									<TileBadges status={status ?? tileStatusOf(standing)} size="sm" />
								</AgentAvatar>
							</span>
						))}
						<AvatarGroupCount className="z-0 rounded-[6px] pl-1 text-[10px] font-medium tabular-nums">{`+${left}`}</AvatarGroupCount>
					</AvatarGroup>
				</TooltipTrigger>
				<TooltipContent {...hint()}>{summary}</TooltipContent>
			</HoverTooltip>
			<PopoverContent align={align} side="bottom" className="w-72 p-2" data-slot="activity-popover">
				<div className="flex min-h-6 items-center justify-between gap-2 px-1.5 pb-1.5">
					<div className="flex items-center gap-1.5">
						<span className="text-xs font-medium text-muted-foreground">Activity</span>
						<span className="text-xs text-muted-foreground tabular-nums">{sorted.length}</span>
					</div>
					{onClearUnread && unreadCount > 0 ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="xs"
										data-action="clear-unread"
										aria-label={`Clear ${plural(unreadCount, "new answer")}`}
										className="-mr-1 text-muted-foreground"
										onClick={() => onClearUnread()}
									/>
								}
							>
								<CheckCheckIcon data-icon="inline-start" />
								Clear new
							</TooltipTrigger>
							<TooltipContent side="bottom">{`Clear ${plural(unreadCount, "new answer")}`}</TooltipContent>
						</HoverTooltip>
					) : null}
				</div>
				<ScrollArea data-slot="activity-grid-scroll" className={ACTIVITY_LIST_CLASS}>
					<ScrollContent>
						<div data-slot="activity-grid" className="grid grid-cols-3 gap-1">
							{sorted.map((item) => {
								const { agent, standing, status } = item;
								const label = callingLabel(item);
								const shortStatus = status ? tileStatusSummary(status) : STANDING_WORD[standing];
								return (
									<HoverTooltip key={agent.id}>
										<TooltipTrigger render={
											<Button
												variant="ghost"
												data-activity-item={agent.id}
												data-standing={standing}
												aria-label={label}
												className="group/tile h-auto min-w-0 flex-col justify-start gap-1 px-1.5 py-2"
												onClick={() => (setOpen(false), onOpen(agent.id))}
											/>
										}>
											<AgentAvatar agent={agent} size="default">
												<TileBadges status={status ?? tileStatusOf(standing)} size="default" ringClass="ring-popover" />
											</AgentAvatar>
											<span className="w-full text-center text-xs wrap-anywhere whitespace-normal">{agent.id}</span>
											<span className={cn("w-full truncate text-center text-[11px] font-normal", STANDING_TEXT[standing])}>
												{shortStatus || STANDING_WORD[standing]}
											</span>
										</TooltipTrigger>
										<TooltipContent side="bottom">{label}</TooltipContent>
									</HoverTooltip>
								);
							})}
						</div>
					</ScrollContent>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
