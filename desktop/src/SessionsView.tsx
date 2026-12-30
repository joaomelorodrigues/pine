// Built-in "sessions" View: a responsive grid of active and recent sessions with live visual
// previews (browser, app control, Design frames, code diffs, terminal/test output, chat excerpts),
// plain-language status, elapsed timers, and segmented completion bars. Rendered directly inside
// Pine's View panel so third-party custom view scripts stay strictly sandboxed and content-free.
import { AppWindowIcon, ArrowUpRightIcon, CheckIcon, FrameIcon, GlobeIcon, LayersIcon, LayoutGridIcon, LayoutTemplateIcon, MessageSquareTextIcon, RadioIcon, ShieldAlertIcon, TerminalIcon, XIcon } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { DesignFrameThumbnail } from "@/components/design-chip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";
import { agentName } from "./agent-names.ts";
import { api, type GoalInfo, media, type SessionSurfaceFacts, type SwarmInfo, type Todo } from "./api.ts";
import { PREVIEWS, store, useModel } from "./model.ts";
import {
	buildSessionCards,
	formatElapsed,
	type SessionCardData,
	type SessionFilter,
	type SessionPreview,
	type SessionSegmentTone,
	type SessionSnapshot,
	type SessionSurface,
	type SessionsStats,
} from "./sessions-view.ts";
import type { World } from "./view-world.ts";

const MAX_FETCH_CARDS = 16;

// ---- Stage preview renderers ------------------------------------------------------------------

function BrowserStage({
	preview,
	agent,
	session,
	frameTick,
	staticSrc,
	hasChips,
}: {
	preview: Extract<SessionPreview, { kind: "browser" }>;
	agent: string;
	session: string;
	frameTick: number;
	staticSrc?: string;
	hasChips?: boolean;
}) {
	const [imgError, setImgError] = useState(false);
	const src = staticSrc ?? (preview.hasFrame ? media.browser(agent, session, frameTick) : undefined);

	useEffect(() => {
		setImgError(false);
	}, [agent, session, preview.hasFrame]);

	if (src && !imgError) {
		return <img src={src} alt={preview.title || preview.hostLabel || "Browser preview"} onError={() => setImgError(true)} className="size-full object-cover object-top" />;
	}

	return (
		<div className="flex size-full flex-col bg-background">
			{!hasChips ? (
				<div className="flex h-4.5 shrink-0 items-center gap-1 border-b border-line-soft bg-muted/80 px-2">
					<span className="size-1.5 rounded-full bg-border" />
					<span className="size-1.5 rounded-full bg-border" />
					<span className="size-1.5 rounded-full bg-border" />
					<span className="ms-1 min-w-0 flex-1 truncate font-mono text-[9px] text-faint">{preview.hostLabel || preview.url || "browser"}</span>
				</div>
			) : null}
			<div className={cn("flex min-h-0 flex-1 flex-col items-start justify-center gap-1 px-2.5 py-2", hasChips && "pt-7")}>
				<div className="flex max-w-full items-center gap-1.5 text-muted-foreground">
					<GlobeIcon className="size-3.5 shrink-0 text-info" />
					<span className="truncate text-[11px] font-medium text-foreground">{preview.title || preview.hostLabel || "Browser session"}</span>
				</div>
				{preview.url ? <span className="w-full truncate font-mono text-[9.5px] text-faint">{preview.url}</span> : null}
			</div>
		</div>
	);
}

function ComputerStage({
	preview,
	agent,
	session,
	frameTick,
	staticSrc,
}: {
	preview: Extract<SessionPreview, { kind: "computer" }>;
	agent: string;
	session: string;
	frameTick: number;
	staticSrc?: string;
}) {
	const [imgError, setImgError] = useState(false);
	const src = staticSrc ?? (preview.hasFrame ? media.computer(agent, session, frameTick) : undefined);

	useEffect(() => {
		setImgError(false);
	}, [agent, session, preview.hasFrame]);

	return (
		<div className="relative flex size-full items-center justify-center bg-muted/60">
			{src && !imgError ? (
				<img src={src} alt={`${preview.app} preview`} onError={() => setImgError(true)} className="size-full object-cover object-top" />
			) : (
				<div className="flex flex-col items-center gap-1 px-3 text-center text-muted-foreground">
					<AppWindowIcon className="size-5 text-faint" />
					<span className="max-w-full truncate text-[11px] font-medium text-foreground">{preview.app}</span>
					{preview.window ? <span className="max-w-full truncate text-[9.5px] text-faint">{preview.window}</span> : null}
				</div>
			)}
			{src && !imgError && preview.pointer ? (
				<span
					aria-hidden
					style={{ left: `${preview.pointer.x * 100}%`, top: `${preview.pointer.y * 100}%` }}
					className="pointer-events-none absolute -translate-x-0.5 -translate-y-0.5 transition-all duration-150"
				>
					<svg viewBox="0 0 18 18" className="size-3.5 drop-shadow">
						<path d="M2.5 1.8L14.8 9.2L9.4 10.4L7.1 15.6L2.5 1.8Z" className="fill-foreground stroke-background" strokeWidth="1.4" strokeLinejoin="round" />
					</svg>
				</span>
			) : null}
		</div>
	);
}

function DiffStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "diff" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col overflow-hidden bg-muted/70 px-2 py-1.5 font-mono text-[9.5px] leading-[1.45]", hasChips && "pt-7")}>
			<div className="mb-1 flex shrink-0 items-center justify-between gap-2 border-b border-line-soft pb-1 text-[9px] text-faint">
				<span className="min-w-0 truncate">{preview.file}</span>
				{preview.added > 0 || preview.removed > 0 ? (
					<span className="flex shrink-0 items-center gap-1 tabular-nums">
						{preview.added > 0 ? <span className="text-add">+{preview.added}</span> : null}
						{preview.removed > 0 ? <span className="text-del">−{preview.removed}</span> : null}
					</span>
				) : null}
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-px overflow-hidden">
				{preview.lines.map((line, i) => (
					<div
						key={i}
						className={cn(
							"truncate rounded-[2px] px-1 whitespace-pre",
							line.op === "+" && "bg-add/14 text-add",
							line.op === "-" && "bg-del/14 text-del",
							line.op === " " && "text-muted-foreground",
						)}
					>
						{line.op === " " ? `  ${line.text}` : `${line.op} ${line.text}`}
					</div>
				))}
			</div>
		</div>
	);
}

function TerminalStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "terminal" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col gap-0.5 overflow-hidden bg-(--term-bg) px-2.5 py-2 font-mono text-[9.5px] leading-[1.48] text-(--term-fg)", hasChips && "pt-7")}>
			<div className="mb-0.5 truncate text-(--term-15)">
				<span className="me-1 text-(--term-8)">$</span>
				{preview.command}
			</div>
			{preview.lines.map((line, i) => (
				<div
					key={i}
					className={cn(
						"truncate",
						line.tone === "ok" && "text-(--term-2)",
						line.tone === "fail" && "text-(--term-1)",
						line.tone === "warn" && "text-(--term-3)",
						line.tone === "dim" && "text-(--term-8)",
					)}
				>
					{line.text}
				</div>
			))}
		</div>
	);
}

function ActivityStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "activity" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col justify-center gap-1 overflow-hidden bg-muted/70 px-2.5 py-2 font-mono text-[9.5px] leading-snug", hasChips && "pt-7")}>
			{preview.items.map((item, i) => (
				<div key={i} className="flex min-w-0 items-center gap-1.5">
					{item.status === "run" ? (
						<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse" />
					) : item.status === "fail" ? (
						<XIcon className="size-2.5 shrink-0 text-destructive" />
					) : (
						<CheckIcon className="size-2.5 shrink-0 text-add" />
					)}
					<span className={cn("shrink-0", item.status === "run" ? "font-medium text-info" : item.status === "fail" ? "text-destructive" : "text-foreground")}>
						{item.tool}
					</span>
					{item.subject ? <span className="min-w-0 flex-1 truncate text-faint">{item.subject}</span> : null}
				</div>
			))}
		</div>
	);
}

function ChatStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "chat" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col justify-between gap-1.5 overflow-hidden bg-muted/65 px-2.5 py-2", hasChips && "pt-7")}>
			<p className={cn("line-clamp-4 text-[10.5px] leading-snug", preview.live ? "text-foreground" : "text-muted-foreground")}>{preview.text}</p>
			{preview.footer ? (
				<span className={cn("truncate font-mono text-[9px]", preview.live ? "text-info" : "text-faint")}>{preview.footer}</span>
			) : null}
		</div>
	);
}

function SurfaceIcon({ s }: { s: SessionSurface }) {
	const c = cn(
		"size-2.5 shrink-0",
		s.kind === "outside" ? "text-warn-ink" : s.active ? "text-info" : "text-muted-foreground",
	);
	switch (s.kind) {
		case "share":
			return <RadioIcon className={c} />;
		case "browser":
			return <GlobeIcon className={c} />;
		case "terminal":
			return <TerminalIcon className={c} />;
		case "design":
			return <LayoutTemplateIcon className={c} />;
		case "canvas":
			return <FrameIcon className={c} />;
		case "computer":
			return <AppWindowIcon className={c} />;
		case "swarm":
			return <LayersIcon className={c} />;
		case "outside":
			return <ShieldAlertIcon className={c} />;
	}
}

const MAX_STAGE_CHIPS = 4;

function StageChips({ badge, surfaces }: { badge?: SessionCardData["badge"]; surfaces?: readonly SessionSurface[] }) {
	const list = surfaces ?? [];
	const hasBadge = Boolean(badge);
	if (!hasBadge && !list.length) return null;

	// Always keep a warn/bad badge first (e.g. Approval); show up to MAX_STAGE_CHIPS chips total + overflow pill.
	const maxSurfaces = Math.max(0, MAX_STAGE_CHIPS - (hasBadge ? 1 : 0));
	const visibleSurfaces = list.slice(0, maxSurfaces);
	const hiddenSurfaces = list.slice(maxSurfaces);

	const chipBase =
		"pointer-events-auto inline-flex h-5 items-center gap-1 rounded-md border border-border/75 bg-popover/90 px-1.5 text-[10px] font-medium leading-none shadow-xs backdrop-blur-xs";

	return (
		<div className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex max-w-[calc(100%-0.75rem)] flex-wrap justify-end gap-1">
			{badge ? (
				<span
					className={cn(
						chipBase,
						badge.tone === "warn" && "text-warn-ink",
						badge.tone === "bad" && "text-destructive",
						badge.tone === "good" && "text-add",
						badge.tone === "info" && "text-info",
						(!badge.tone || badge.tone === "default") && "text-foreground",
					)}
				>
					{badge.label}
				</span>
			) : null}
			{visibleSurfaces.map((sf) => (
				<HoverTooltip key={sf.kind}>
					<TooltipTrigger
						render={
							<span
								className={cn(
									chipBase,
									sf.kind === "outside" ? "text-warn-ink" : sf.active ? "text-foreground" : "text-muted-foreground",
								)}
							>
								<SurfaceIcon s={sf} />
								<span className="tabular-nums">{sf.label}</span>
							</span>
						}
					/>
					<TooltipContent side="top">{sf.title ?? sf.label}</TooltipContent>
				</HoverTooltip>
			))}
			{hiddenSurfaces.length > 0 ? (
				<HoverTooltip>
					<TooltipTrigger
						render={
							<span className={cn(chipBase, "text-muted-foreground tabular-nums")}>
								+{hiddenSurfaces.length}
							</span>
						}
					/>
					<TooltipContent side="top">{hiddenSurfaces.map((s) => s.title ?? s.label).join(" · ")}</TooltipContent>
				</HoverTooltip>
			) : null}
		</div>
	);
}

// ---- Card & Grid ------------------------------------------------------------------------------

const SEGMENT_CLASS: Record<SessionSegmentTone, string> = {
	done: "bg-primary",
	active: "bg-info motion-safe:animate-pulse",
	warn: "bg-warn",
	bad: "bg-destructive",
	empty: "bg-border/75",
};

const STATUS_TONE_CLASS = {
	default: "text-muted-foreground",
	info: "text-info",
	warn: "text-warn-ink",
	bad: "text-destructive",
	good: "text-add",
} as const;

const SessionCard = memo(function SessionCard({
	card,
	selected,
	now,
	frameTick,
	staticPreviewSrc,
	onSelect,
	onOpen,
	onApprove,
}: {
	card: SessionCardData;
	selected: boolean;
	now: number;
	frameTick: number;
	staticPreviewSrc?: string;
	onSelect: () => void;
	onOpen: () => void;
	onApprove?: () => void;
}) {
	const elapsed = card.startedAt !== undefined ? Math.max(0, now - card.startedAt) : card.elapsedMs;
	const hasChips = Boolean(card.badge || card.surfaces?.length);

	return (
		<article
			data-slot="session-card"
			data-session-key={card.key}
			data-selected={selected ? "" : undefined}
			data-category={card.category}
			role="button"
			tabIndex={0}
			onClick={onSelect}
			onDoubleClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					onOpen();
				} else if (e.key === " ") {
					e.preventDefault();
					onSelect();
				}
			}}
			className={cn(
				"group/session flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-line-soft bg-card p-2 text-start transition-colors outline-none",
				"hover:bg-secondary focus-visible:bg-active-fill",
				selected && "border-border bg-active-fill hover:bg-active-fill",
			)}
		>
			{/* 16:10 live preview stage */}
			<div className="relative aspect-16/10 w-full overflow-hidden rounded-md border border-line-soft bg-muted/60">
				{card.preview.kind === "browser" ? (
					<BrowserStage preview={card.preview} agent={card.agent} session={card.session} frameTick={frameTick} staticSrc={staticPreviewSrc} hasChips={hasChips} />
				) : card.preview.kind === "computer" ? (
					<ComputerStage preview={card.preview} agent={card.agent} session={card.session} frameTick={frameTick} staticSrc={staticPreviewSrc} />
				) : card.preview.kind === "design" ? (
					<DesignFrameThumbnail
						agent={card.agent}
						session={card.session}
						workspace={card.preview.workspace}
						scope={card.preview.scope}
						file={card.preview.file}
						title={card.preview.title}
						frameKind={card.preview.frameKind}
						version={card.preview.version}
						previewSrc={staticPreviewSrc}
						fit="smart"
					/>
				) : card.preview.kind === "diff" ? (
					<DiffStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "terminal" ? (
					<TerminalStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "activity" ? (
					<ActivityStage preview={card.preview} hasChips={hasChips} />
				) : (
					<ChatStage preview={card.preview} hasChips={hasChips} />
				)}

				<StageChips badge={card.badge} surfaces={card.surfaces} />

				{/* Quick open button on hover */}
				<div className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100">
					{card.ask && onApprove ? (
						<Button
							size="xs"
							data-action="allow"
							className="h-5.5 px-2 text-[11px]"
							onClick={(e) => {
								e.stopPropagation();
								onApprove();
							}}
						>
							Answer
						</Button>
					) : null}
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="secondary"
									size="icon-xs"
									className="size-5.5 border border-border/70 bg-popover/90"
									aria-label={`Open ${card.title}`}
									onClick={(e) => {
										e.stopPropagation();
										onOpen();
									}}
								/>
							}
						>
							<ArrowUpRightIcon className="size-3" />
						</TooltipTrigger>
						<TooltipContent side="top">Open conversation</TooltipContent>
					</HoverTooltip>
				</div>
			</div>

			{/* Title, agent tag, status, elapsed */}
			<div className="flex min-w-0 flex-col gap-0.5 px-0.5">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={card.title}>
						{card.title}
					</span>
					<span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-faint">
						<AgentAvatar agent={{ id: card.agent, color: card.agentColor, initials: card.agentInitials, main: card.agentMain }} size="xs" />
						<span className="max-w-18 truncate">{agentName(card.agent)}</span>
					</span>
				</div>
				<div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px]">
					<span className={cn("min-w-0 truncate", STATUS_TONE_CLASS[card.statusTone])} title={card.statusText}>
						{card.statusText}
					</span>
					{elapsed !== undefined ? <span className="shrink-0 text-[11px] text-faint tabular-nums">{formatElapsed(elapsed)}</span> : null}
				</div>
			</div>

			{/* Segmented completion bar */}
			<div data-slot="session-segments" aria-hidden className="flex h-1 w-full gap-0.5 px-0.5">
				{card.segments.map((tone, i) => (
					<span key={i} className={cn("flex-1 rounded-full transition-colors", SEGMENT_CLASS[tone])} />
				))}
			</div>
		</article>
	);
});

const OVERVIEW_FILTER_KEY = "pine.views.overview.filter";
const OVERVIEW_AGENT_KEY = "pine.views.overview.agent";
const VALID_FILTERS = new Set<SessionFilter>(["all", "active", "needs", "done"]);

function loadSessionFilter(): SessionFilter {
	try {
		const raw = localStorage.getItem(OVERVIEW_FILTER_KEY) as SessionFilter | null;
		return raw && VALID_FILTERS.has(raw) ? raw : "all";
	} catch {
		return "all";
	}
}

function loadAgentFilter(): string {
	try {
		return localStorage.getItem(OVERVIEW_AGENT_KEY) || "all";
	} catch {
		return "all";
	}
}

export interface SessionsGridProps {
	cards: ReadonlyArray<SessionCardData>;
	stats: SessionsStats;
	agents: ReadonlyArray<{ id: string; color?: string; initials?: string; main?: boolean }>;
	filter?: SessionFilter;
	onFilterChange?: (filter: SessionFilter) => void;
	agentFilter?: string;
	onAgentFilterChange?: (agent: string) => void;
	selectedKey?: string;
	loading?: boolean;
	now?: number;
	frameTick?: number;
	staticPreviewSrcs?: Readonly<Record<string, string>>;
	onSelect: (card: SessionCardData) => void;
	onOpen: (card: SessionCardData) => void;
	onApprove?: (card: SessionCardData) => void;
}

/** Presentational Sessions View grid — used live in `ViewPanel` and in Storybook stories. */
export function SessionsGrid({
	cards,
	stats,
	agents,
	filter: controlledFilter,
	onFilterChange,
	agentFilter: controlledAgentFilter,
	onAgentFilterChange,
	selectedKey,
	loading = false,
	now = Date.now(),
	frameTick = 0,
	staticPreviewSrcs,
	onSelect,
	onOpen,
	onApprove,
}: SessionsGridProps) {
	const [localFilter, setLocalFilter] = useState<SessionFilter>("all");
	const [localAgentFilter, setLocalAgentFilter] = useState<string>("all");
	const filter = controlledFilter ?? localFilter;
	const rawAgentFilter = controlledAgentFilter ?? localAgentFilter;
	const agentFilter = rawAgentFilter !== "all" && agents.length > 0 && !agents.some((a) => a.id === rawAgentFilter) ? "all" : rawAgentFilter;
	const setFilter = (next: SessionFilter) => {
		if (onFilterChange) onFilterChange(next);
		else setLocalFilter(next);
	};
	const setAgentFilter = (next: string) => {
		if (onAgentFilterChange) onAgentFilterChange(next);
		else setLocalAgentFilter(next);
	};

	const visible = useMemo(() => {
		return cards.filter((c) => {
			if (agentFilter !== "all" && c.agent !== agentFilter) return false;
			if (filter === "active") return c.running;
			if (filter === "needs") return c.category === "needs";
			if (filter === "done") return c.category === "done";
			return true;
		});
	}, [cards, filter, agentFilter]);

	const activeCards = useMemo(() => visible.filter((c) => c.category !== "done"), [visible]);
	const recentCards = useMemo(() => visible.filter((c) => c.category === "done"), [visible]);
	const splitGroups = filter === "all" && activeCards.length > 0 && recentCards.length > 0;

	const agentOptions = useMemo(
		() => [{ value: "all", label: "All agents" }, ...agents.map((a) => ({ value: a.id, label: agentName(a.id) }))],
		[agents],
	);
	const pickedAgent = agentFilter === "all" ? undefined : agents.find((a) => a.id === agentFilter);

	return (
		<div data-slot="sessions-view" className="@container flex size-full min-h-0 flex-col bg-background">
			{/* Sub-bar: filters, agent selector, quiet live counters */}
			<div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line-soft px-3 py-1.5">
				<ToggleGroup
					size="sm"
					variant="outline"
					spacing={0}
					aria-label="Filter sessions"
					value={[filter]}
					onValueChange={(next) => next[0] && setFilter(next[0] as SessionFilter)}
				>
					<ToggleGroupItem value="all" className="h-6 gap-1 px-2 text-xs">
						All <span className="text-[10.5px] text-faint tabular-nums">{stats.all}</span>
					</ToggleGroupItem>
					<ToggleGroupItem value="active" className="h-6 gap-1 px-2 text-xs">
						Active <span className="text-[10.5px] text-faint tabular-nums">{stats.active}</span>
					</ToggleGroupItem>
					{stats.needs > 0 || filter === "needs" ? (
						<ToggleGroupItem value="needs" className="h-6 gap-1 px-2 text-xs">
							Needs you <span className="text-[10.5px] text-warn-ink tabular-nums">{stats.needs}</span>
						</ToggleGroupItem>
					) : null}
					<ToggleGroupItem value="done" className="h-6 gap-1 px-2 text-xs">
						Done <span className="text-[10.5px] text-faint tabular-nums">{stats.done}</span>
					</ToggleGroupItem>
				</ToggleGroup>

				{agents.length > 1 ? (
					<Select items={agentOptions} value={agentFilter} onValueChange={(v) => v && setAgentFilter(String(v))}>
						<SelectTrigger size="sm" aria-label="Filter by agent" className="h-6 min-w-0 gap-1.5 px-2 text-xs">
							<SelectValue>
								<span className="flex min-w-0 items-center gap-1.5">
									{pickedAgent ? <AgentAvatar agent={pickedAgent} size="xs" /> : null}
									<span className="truncate">{pickedAgent ? agentName(pickedAgent.id) : "All agents"}</span>
								</span>
							</SelectValue>
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false} align="start">
							<SelectGroup>
								<SelectItem value="all">All agents</SelectItem>
								{agents.map((a) => (
									<SelectItem key={a.id} value={a.id}>
										<span className="flex items-center gap-1.5">
											<AgentAvatar agent={a} size="xs" />
											<span>{agentName(a.id)}</span>
										</span>
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				) : null}

				<span className="min-w-0 flex-1" />

				<div className="hidden items-center gap-3 text-xs text-muted-foreground tabular-nums @[520px]:flex">
					<span className="inline-flex items-center gap-1.5">
						<span aria-hidden className="size-1.5 rounded-full bg-primary" />
						<strong className="font-medium text-foreground">{stats.active}</strong> working
					</span>
					{stats.checking > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="size-1.5 rounded-full bg-info" />
							<strong className="font-medium text-foreground">{stats.checking}</strong> checking
						</span>
					) : null}
					{stats.needs > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="size-1.5 rounded-full bg-warn" />
							<strong className="font-medium text-foreground">{stats.needs}</strong> needs you
						</span>
					) : null}
					{stats.finishedToday > 0 ? (
						<span>
							<strong className="font-medium text-foreground">{stats.finishedToday}</strong> done today
						</span>
					) : null}
				</div>
			</div>

			{/* Scrollable grid */}
			<ScrollArea className="min-h-0 flex-1 *:data-[slot=scroll-area-viewport]:scroll-fade">
				<div className="flex flex-col gap-4 p-3">
					{loading && !cards.length ? (
						<div data-slot="sessions-view-skeleton" className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
							{[0, 1, 2, 3, 4, 5].map((i) => (
								<div key={i} className="flex flex-col gap-2 rounded-lg border border-line-soft bg-card p-2">
									<Skeleton className="aspect-16/10 w-full rounded-md" />
									<Skeleton className="h-3.5 w-2/3" />
									<Skeleton className="h-3 w-1/2" />
									<Skeleton className="h-1 w-full rounded-full" />
								</div>
							))}
						</div>
					) : !visible.length ? (
						<Empty className="py-10">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									{filter === "all" ? <LayoutGridIcon /> : <MessageSquareTextIcon />}
								</EmptyMedia>
								<EmptyTitle>{filter === "all" ? "No sessions yet" : `No ${filter === "needs" ? "sessions waiting on you" : `${filter} sessions`}`}</EmptyTitle>
								<EmptyDescription>
									{filter === "all"
										? "Start a conversation or run a task and its live preview will appear here."
										: "Switch back to All to see your other sessions."}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : splitGroups ? (
						<>
							<section className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
									<span className="inline-flex items-center gap-1.5 font-medium">
										<span aria-hidden className="size-1.5 rounded-full bg-primary" />
										Running &amp; waiting · {activeCards.length}
									</span>
									<span className="hidden text-[11px] text-faint @[560px]:inline">Click to inspect · Double-click to open</span>
								</div>
								<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
									{activeCards.map((card) => (
										<SessionCard
											key={card.key}
											card={card}
											selected={selectedKey === card.key}
											now={now}
											frameTick={frameTick}
											staticPreviewSrc={staticPreviewSrcs?.[card.key]}
											onSelect={() => onSelect(card)}
											onOpen={() => onOpen(card)}
											onApprove={onApprove ? () => onApprove(card) : undefined}
										/>
									))}
								</div>
							</section>
							<section className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
									<span className="font-medium">Recent · {recentCards.length}</span>
								</div>
								<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
									{recentCards.map((card) => (
										<SessionCard
											key={card.key}
											card={card}
											selected={selectedKey === card.key}
											now={now}
											frameTick={frameTick}
											staticPreviewSrc={staticPreviewSrcs?.[card.key]}
											onSelect={() => onSelect(card)}
											onOpen={() => onOpen(card)}
											onApprove={onApprove ? () => onApprove(card) : undefined}
										/>
									))}
								</div>
							</section>
						</>
					) : (
						<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
							{visible.map((card) => (
								<SessionCard
									key={card.key}
									card={card}
									selected={selectedKey === card.key}
									now={now}
									frameTick={frameTick}
									staticPreviewSrc={staticPreviewSrcs?.[card.key]}
									onSelect={() => onSelect(card)}
									onOpen={() => onOpen(card)}
									onApprove={onApprove ? () => onApprove(card) : undefined}
								/>
							))}
						</div>
					)}
				</div>
			</ScrollArea>
		</div>
	);
}

// ---- Connected live Sessions View -------------------------------------------------------------

export function SessionsView({
	world,
	worldVersion,
	seeded,
	colorOf,
	selectedJobId,
	onSelectJob,
	onSelectAgent,
}: {
	world: World;
	worldVersion: number;
	seeded: boolean;
	colorOf: (agent: string) => string;
	selectedJobId?: number;
	onSelectJob: (jobId: number) => void;
	onSelectAgent: (agent: string) => void;
}) {
	const s = useModel(store);
	useModel(PREVIEWS);
	const [filter, setFilterState] = useState<SessionFilter>(loadSessionFilter);
	const [agentFilter, setAgentFilterState] = useState<string>(loadAgentFilter);
	const [selectedKey, setSelectedKey] = useState<string>();

	const setFilter = (next: SessionFilter) => {
		setFilterState(next);
		try {
			localStorage.setItem(OVERVIEW_FILTER_KEY, next);
		} catch {
			// Storage may be unavailable in private browsing.
		}
	};
	const setAgentFilter = (next: string) => {
		setAgentFilterState(next);
		try {
			if (next === "all") localStorage.removeItem(OVERVIEW_AGENT_KEY);
			else localStorage.setItem(OVERVIEW_AGENT_KEY, next);
		} catch {
			// Storage may be unavailable in private browsing.
		}
	};
	const [todosByKey, setTodosByKey] = useState<Map<string, readonly Todo[]>>(() => new Map());
	const [goalsByKey, setGoalsByKey] = useState<Map<string, GoalInfo>>(() => new Map());
	const [swarmsByKey, setSwarmsByKey] = useState<Map<string, SwarmInfo>>(() => new Map());
	const [surfacesByKey, setSurfacesByKey] = useState<Map<string, SessionSurfaceFacts>>(() => new Map());
	const [snapshots, setSnapshots] = useState<Map<string, SessionSnapshot>>(() => new Map());
	const [now, setNow] = useState(() => Date.now());
	const [frameTick, setFrameTick] = useState(0);
	const inFlight = useRef(new Set<string>());
	const fetchedStamp = useRef(new Map<string, string>());

	// Fetch cross-agent work lists (todos, goals, swarms, surfaces) on mount and whenever world updates (throttled).
	useEffect(() => {
		let gone = false;
		let pending: number | undefined;
		let lastFetch = 0;

		const loadWork = () => {
			lastFetch = Date.now();
			void api.work().then(
				(w) => {
					if (gone) return;
					const nextTodos = new Map<string, readonly Todo[]>();
					for (const entry of w.todos) nextTodos.set(`${entry.agent}:${entry.session}`, entry.items);
					const nextGoals = new Map<string, GoalInfo>();
					for (const g of w.goals) nextGoals.set(`${g.agent}:${g.session}`, g);
					const nextSwarms = new Map<string, SwarmInfo>();
					for (const sw of w.swarms) nextSwarms.set(`${sw.agent}:${sw.session}`, sw);
					const nextSurfaces = new Map<string, SessionSurfaceFacts>();
					if (w.surfaces) {
						for (const [k, v] of Object.entries(w.surfaces)) nextSurfaces.set(k, v);
					}
					setTodosByKey(nextTodos);
					setGoalsByKey(nextGoals);
					setSwarmsByKey(nextSwarms);
					setSurfacesByKey(nextSurfaces);
				},
				() => undefined,
			);
		};

		const elapsed = Date.now() - lastFetch;
		if (elapsed >= 2000) loadWork();
		else pending = window.setTimeout(loadWork, 2000 - elapsed);

		const poll = window.setInterval(() => {
			if (!document.hidden && store.focused) loadWork();
		}, 6000);

		return () => {
			gone = true;
			if (pending !== undefined) window.clearTimeout(pending);
			window.clearInterval(poll);
		};
	}, [worldVersion, s.home, s.service.host]);

	// Build cards from live world, conversations, tabs, work lists, and cached snapshots.
	const { cards, stats } = useMemo(() => {
		// Merge any already-loaded conversation preview excerpts into snapshots without mutating state.
		const mergedSnapshots = new Map(snapshots);
		for (const [agentId, list] of s.conversations) {
			for (const c of list) {
				const key = `${agentId}:${c.session}`;
				const cachedPreview = s.conversationPreview(agentId, c.session);
				const lastMsg = cachedPreview?.messages?.at(-1)?.text;
				if (lastMsg && !mergedSnapshots.get(key)?.excerpt) {
					const prev = mergedSnapshots.get(key) ?? {};
					mergedSnapshots.set(key, { ...prev, excerpt: lastMsg });
				}
			}
		}
		return buildSessionCards({
			world,
			now,
			agents: s.agents,
			colorOf,
			conversations: s.conversations,
			titleOf: (a, sess) => s.titleOf(a, sess),
			tabs: s.tabs,
			todosByKey,
			goalsByKey,
			swarmsByKey,
			daemonSurfacesByKey: surfacesByKey,
			snapshots: mergedSnapshots,
			isSharedOf: (a, sess) => s.isShared(a, sess),
			liveShareCountOf: (a, sess) => s.sessionLiveCount(a, sess),
			backgroundCountOf: (a, sess) => s.backgrounds.get(`${a}:${sess}`)?.length ?? 0,
		});
	}, [world, worldVersion, now, s.agents, s.conversations, s.tabs, s.shares, s.backgrounds, colorOf, todosByKey, goalsByKey, swarmsByKey, surfacesByKey, snapshots, PREVIEWS.v]);

	// Tick elapsed timers once per second only while at least one session is actively running.
	const anyRunning = stats.active > 0;
	useEffect(() => {
		if (!anyRunning) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [anyRunning]);

	// Bump frameTick gently (2.5s) only while an active card streams a live browser or computer frame.
	const anyLiveVisual = cards.some(
		(c) => c.running && ((c.preview.kind === "browser" && c.preview.hasFrame) || (c.preview.kind === "computer" && c.preview.hasFrame)),
	);
	useEffect(() => {
		if (!anyLiveVisual || !s.focused) return;
		const id = window.setInterval(() => {
			if (!document.hidden) setFrameTick((n) => n + 1);
		}, 2500);
		return () => window.clearInterval(id);
	}, [anyLiveVisual, s.focused]);

	// Lazily hydrate lightweight transcript/browser/computer snapshots for top visible cards not already open in a tab.
	const openChatKeys = useMemo(() => new Set(s.tabs.filter((t) => t.kind === "chat").map((t) => `${t.agent}:${t.session}`)), [s.tabs]);
	const hydrateSignature = cards
		.slice(0, MAX_FETCH_CARDS)
		.map((c) => `${c.key}|${c.hints.taskStamp ?? ""}|${c.hints.wantsBrowser ? "b" : ""}|${c.hints.wantsComputer ? "c" : ""}`)
		.join("\n");

	useEffect(() => {
		let gone = false;
		const targets = cards.slice(0, MAX_FETCH_CARDS);

		for (const card of targets) {
			const { taskId, taskStamp, wantsBrowser, wantsComputer } = card.hints;
			const isOpenTab = openChatKeys.has(card.key);

			// 1. Fetch latest task transcript when not already live in an open tab and stamp changed.
			if (taskId !== undefined && taskStamp && !isOpenTab && fetchedStamp.current.get(`t:${card.key}`) !== taskStamp) {
				const flightKey = `t:${card.key}:${taskStamp}`;
				if (!inFlight.current.has(flightKey)) {
					inFlight.current.add(flightKey);
					void api
						.transcript(taskId, false)
						.then((res) => {
							if (gone) return;
							fetchedStamp.current.set(`t:${card.key}`, taskStamp);
							setSnapshots((prev) => {
								const next = new Map(prev);
								const cur = next.get(card.key) ?? {};
								next.set(card.key, {
									...cur,
									taskId,
									stamp: taskStamp,
									entries: res.entries,
									designTouches: res.task.meta.designTouches,
								});
								return next;
							});
						})
						.catch(() => undefined)
						.finally(() => inFlight.current.delete(flightKey));
				}
			} else if (taskId === undefined && !isOpenTab && !s.conversationPreview(card.agent, card.session) && !fetchedStamp.current.has(`p:${card.key}`)) {
				// No recent job in `world` (older idle session): warm Pine's existing conversation preview cache once.
				fetchedStamp.current.set(`p:${card.key}`, "1");
				void s.loadConversationPreview(card.agent, card.session);
			}

			// 2. Fetch BrowserState only for sessions that actually touched browser tools.
			if (wantsBrowser) {
				const bStamp = `${card.running ? frameTick : "settled"}:${taskStamp ?? ""}`;
				const bKey = `b:${card.key}`;
				if (fetchedStamp.current.get(bKey) !== bStamp && !inFlight.current.has(bKey)) {
					inFlight.current.add(bKey);
					void api
						.browser(card.agent, card.session)
						.then((browser) => {
							if (gone) return;
							fetchedStamp.current.set(bKey, bStamp);
							setSnapshots((prev) => {
								const next = new Map(prev);
								next.set(card.key, { ...(next.get(card.key) ?? {}), browser });
								return next;
							});
						})
						.catch(() => undefined)
						.finally(() => inFlight.current.delete(bKey));
				}
			}

			// 3. Fetch ComputerState only for sessions that actually touched app-control tools.
			if (wantsComputer) {
				const cStamp = `${card.running ? frameTick : "settled"}:${taskStamp ?? ""}`;
				const cKey = `c:${card.key}`;
				if (fetchedStamp.current.get(cKey) !== cStamp && !inFlight.current.has(cKey)) {
					inFlight.current.add(cKey);
					void api
						.computer(card.agent, card.session)
						.then((computer) => {
							if (gone) return;
							fetchedStamp.current.set(cKey, cStamp);
							setSnapshots((prev) => {
								const next = new Map(prev);
								next.set(card.key, { ...(next.get(card.key) ?? {}), computer });
								return next;
							});
						})
						.catch(() => undefined)
						.finally(() => inFlight.current.delete(cKey));
				}
			}
		}

		return () => {
			gone = true;
		};
	}, [hydrateSignature, frameTick, openChatKeys]);

	// Keep selection in sync when the inspector selects a job externally.
	const activeSelectedKey = useMemo(() => {
		if (selectedJobId !== undefined) {
			const match = cards.find((c) => c.jobId === selectedJobId);
			if (match) return match.key;
		}
		return selectedKey;
	}, [selectedJobId, selectedKey, cards]);

	const agentList = useMemo(
		() => s.agents.map((a) => ({ id: a.id, color: colorOf(a.id), initials: a.initials, main: a.main })),
		[s.agents, colorOf],
	);

	return (
		<SessionsGrid
			cards={cards}
			stats={stats}
			agents={agentList}
			filter={filter}
			onFilterChange={setFilter}
			agentFilter={agentFilter}
			onAgentFilterChange={setAgentFilter}
			selectedKey={activeSelectedKey}
			loading={!seeded}
			now={now}
			frameTick={frameTick}
			onSelect={(card) => {
				setSelectedKey(card.key);
				if (card.jobId !== undefined) onSelectJob(card.jobId);
				else onSelectAgent(card.agent);
			}}
			onOpen={(card) => {
				void store.openTab(card.agent, card.session, true, true, undefined, false, true);
			}}
			onApprove={(card) => {
				if (card.ask) store.ask(card.ask.id);
				else void store.openTab(card.agent, card.session, true, true, undefined, false, true);
			}}
		/>
	);
}
