// Built-in "agents" internal View: full-content agent operations and topology control room.
// Shows every agent with its real active task/tool subjects, live delegation & sub-agent trees,
// step progress, conversations, triggers (event sources & schedules), live boards with actual
// task text, and MCP/skill fleet wiring with hover cross-highlighting.
import {
	ArrowUpRightIcon,
	BotIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	CircleXIcon,
	ClipboardListIcon,
	ClockIcon,
	CornerDownRightIcon,
	GitBranchIcon,
	PlugIcon,
	RadioIcon,
	ShieldAlertIcon,
	SparklesIcon,
	WrenchIcon,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";
import { agentName } from "./agent-names.ts";
import { api, type BoardView, type GoalInfo, type SwarmInfo, type Todo } from "./api.ts";
import {
	type AgentOpCard,
	type AgentsFilter,
	type AgentsStats,
	type AgentWorkItem,
	type BoardOpCard,
	buildAgentsView,
	type FleetResourceItem,
	inTime,
	type TriggerScheduleItem,
	type TriggerSourceItem,
} from "./agents-view.ts";
import { store, useModel } from "./model.ts";
import { formatElapsed, type SessionSegmentTone } from "./sessions-view.ts";
import type { Holdings } from "./view-state.ts";
import type { World } from "./view-world.ts";

const SEGMENT_CLASS: Record<SessionSegmentTone, string> = {
	done: "bg-primary",
	active: "bg-info motion-safe:animate-pulse",
	warn: "bg-warn",
	bad: "bg-destructive",
	empty: "bg-border/75",
};

type HoverLink =
	| { k: "agent"; id: string }
	| { k: "agents"; ids: ReadonlySet<string> }
	| undefined;

function shortMs(ms?: number): string | undefined {
	if (ms === undefined) return undefined;
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

// ---- Active work block inside an Agent card ---------------------------------------------------

function WorkBlock({
	agentId,
	work,
	now,
	selectedJobId,
	onSelectJob,
	onOpenConversation,
	onApprove,
}: {
	agentId: string;
	work: AgentWorkItem;
	now: number;
	selectedJobId?: number;
	onSelectJob: (jobId: number) => void;
	onOpenConversation: (agent: string, session: string) => void;
	onApprove: (askId: string) => void;
}) {
	const elapsed = work.startedAt !== undefined ? Math.max(0, now - work.startedAt) : work.elapsedMs;
	const selected = work.jobId !== undefined && selectedJobId === work.jobId;

	return (
		<div
			data-slot="agent-work-block"
			data-selected={selected ? "" : undefined}
			onClick={(e) => {
				if (work.jobId !== undefined) {
					e.stopPropagation();
					onSelectJob(work.jobId);
				}
			}}
			onDoubleClick={(e) => {
				e.stopPropagation();
				onOpenConversation(agentId, work.session);
			}}
			className={cn(
				"flex flex-col gap-1.5 rounded-md border border-line-soft bg-muted/45 p-2 transition-colors",
				work.jobId !== undefined && "cursor-pointer hover:bg-muted/80",
				selected && "border-border bg-active-fill hover:bg-active-fill",
			)}
		>
			{/* Task title + conversation + elapsed */}
			<div className="flex min-w-0 items-center gap-1.5">
				<span
					aria-hidden
					className={cn(
						"size-1.5 shrink-0 rounded-full",
						work.tone === "warn" && "bg-warn",
						work.tone === "bad" && "bg-destructive",
						work.tone === "info" && "bg-info motion-safe:animate-pulse",
						work.tone === "default" && "bg-primary motion-safe:animate-pulse",
					)}
				/>
				<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={work.label}>
					{work.label}
				</span>
				{work.worktreeBranch ? (
					<span className="hidden items-center gap-0.5 rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground @[440px]:inline-flex">
						<GitBranchIcon className="size-2.5 shrink-0" />
						<span className="max-w-24 truncate">{work.worktreeBranch}</span>
					</span>
				) : null}
				<span className="shrink-0 text-[11px] text-faint tabular-nums">{formatElapsed(elapsed)}</span>
			</div>

			{/* Concrete live operation (actual command, file, browser, or swarm round) */}
			<div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px]">
				<span
					className={cn(
						"min-w-0 truncate font-mono text-[11px]",
						work.tone === "warn" && "font-sans text-warn-ink",
						work.tone === "bad" && "font-sans text-destructive",
						work.tone === "info" && "font-sans text-info",
						work.tone === "default" && "text-muted-foreground",
					)}
					title={work.doingText}
				>
					{work.doingText}
				</span>
				<span className="shrink-0 text-[10.5px] text-faint">{work.origin}</span>
			</div>

			{/* Inline approval action when blocked on the owner */}
			{work.ask ? (
				<div className="flex items-center gap-2 rounded bg-warn-soft px-2 py-1 text-[11.5px]">
					<span className="min-w-0 flex-1 truncate text-foreground">{work.ask.summary}</span>
					<Button
						size="xs"
						data-action="allow"
						className="h-5.5 shrink-0 px-2 text-[11px]"
						onClick={(e) => {
							e.stopPropagation();
							onApprove(work.ask!.id);
						}}
					>
						Answer
					</Button>
				</div>
			) : null}

			{/* Current step text + segmented bar */}
			{work.steps?.current ? (
				<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
					<span className="min-w-0 truncate">{work.steps.current}</span>
					<span className="shrink-0 font-mono text-[10.5px] text-faint tabular-nums">
						{work.steps.done}/{work.steps.total}
					</span>
				</div>
			) : null}

			<div aria-hidden className="flex h-1 w-full gap-0.5">
				{work.segments.map((tone, i) => (
					<span key={i} className={cn("flex-1 rounded-full", SEGMENT_CLASS[tone])} />
				))}
			</div>

			{/* Live delegation & sub-agent tree */}
			{work.children.length > 0 ? (
				<div className="mt-0.5 flex flex-col gap-1 border-t border-line-soft pt-1.5">
					{work.children.map((c) => {
						const cElapsed = c.startedAt !== undefined ? Math.max(0, now - c.startedAt) : c.elapsedMs;
						const cSel = selectedJobId === c.jobId;
						return (
							<button
								key={c.jobId}
								type="button"
								onClick={(e) => {
									e.stopPropagation();
									onSelectJob(c.jobId);
								}}
								className={cn(
									"flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-start text-[11px] transition-colors hover:bg-secondary",
									cSel && "bg-active-fill",
								)}
							>
								<CornerDownRightIcon className="size-3 shrink-0 text-faint" />
								<span
									aria-hidden
									className={cn(
										"size-1.5 shrink-0 rounded-full",
										c.status === "asking" && "bg-warn",
										c.status === "failed" && "bg-destructive",
										c.status === "done" && "bg-primary",
										c.status === "running" && "bg-info motion-safe:animate-pulse",
									)}
								/>
								<span className="shrink-0 font-medium text-foreground">
									{c.kind === "subagent" ? "sub-agent" : agentName(c.agent)}
								</span>
								<span className="min-w-0 flex-1 truncate text-muted-foreground" title={`${c.label} · ${c.doingText}`}>
									{c.doingText || c.label}
								</span>
								<span className="shrink-0 text-[10.5px] text-faint tabular-nums">{formatElapsed(cElapsed)}</span>
							</button>
						);
					})}
				</div>
			) : null}

			{/* Compact recent tool trail */}
			{work.recentCalls.length > 0 ? (
				<div className="flex flex-wrap items-center gap-1 pt-0.5">
					{work.recentCalls.map((call, idx) => (
						<span
							key={`${call.tool}:${idx}`}
							className={cn(
								"inline-flex max-w-44 items-center gap-1 rounded border border-line-soft bg-card px-1.5 py-0.5 font-mono text-[10px]",
								call.running && "border-info/40 text-info",
								call.ok === false && "border-destructive/40 text-destructive",
								call.ok !== false && !call.running && "text-muted-foreground",
							)}
						>
							<span className="truncate">{call.subject ? `${call.tool} ${call.subject}` : call.tool}</span>
							{call.ms !== undefined ? <span className="shrink-0 text-faint tabular-nums">{shortMs(call.ms)}</span> : null}
						</span>
					))}
				</div>
			) : null}
		</div>
	);
}

// ---- Deep Agent Card --------------------------------------------------------------------------

const AgentCard = memo(function AgentCard({
	agent,
	now,
	selected,
	highlighted,
	dimmed,
	selectedJobId,
	onHover,
	onSelectAgent,
	onSelectJob,
	onOpenConversation,
	onApprove,
}: {
	agent: AgentOpCard;
	now: number;
	selected: boolean;
	highlighted: boolean;
	dimmed: boolean;
	selectedJobId?: number;
	onHover: (hover: HoverLink) => void;
	onSelectAgent: () => void;
	onSelectJob: (jobId: number) => void;
	onOpenConversation: (agent: string, session: string) => void;
	onApprove: (askId: string) => void;
}) {
	const isBusy = agent.status === "working" || agent.status === "swarm" || agent.status === "asking";

	return (
		<article
			data-slot="agent-op-card"
			data-agent={agent.id}
			data-status={agent.status}
			data-selected={selected ? "" : undefined}
			onMouseEnter={() => onHover({ k: "agent", id: agent.id })}
			onMouseLeave={() => onHover(undefined)}
			onClick={onSelectAgent}
			onDoubleClick={() => onOpenConversation(agent.id, agent.activeWork[0]?.session ?? "main")}
			className={cn(
				"group/agent flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-line-soft bg-card p-2.5 transition-colors",
				"hover:bg-secondary/60",
				selected && "border-border bg-active-fill hover:bg-active-fill",
				highlighted && !selected && "border-info/50 bg-secondary",
				dimmed && "opacity-55",
			)}
		>
			{/* Agent identity row */}
			<div className="flex min-w-0 items-start gap-2">
				<div className="relative mt-0.5 shrink-0">
					<AgentAvatar agent={{ id: agent.id, color: agent.color, initials: agent.initials, main: agent.main }} size="sm" />
					{isBusy ? (
						<span
							aria-hidden
							className={cn(
								"absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card",
								agent.status === "asking" ? "bg-warn" : "bg-info motion-safe:animate-pulse",
							)}
						/>
					) : null}
				</div>

				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						<span className="truncate text-xs font-semibold text-foreground">{agentName(agent.id)}</span>
						{agent.main ? (
							<Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-normal">
								main
							</Badge>
						) : null}
						<Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal text-muted-foreground">
							{agent.heldMode ? `${agent.heldMode} (held)` : agent.mode}
						</Badge>
						{agent.outside ? (
							<HoverTooltip>
								<TooltipTrigger render={<ShieldAlertIcon className="size-3 shrink-0 text-warn-ink" />} />
								<TooltipContent>Read outside content — asks before sending out</TooltipContent>
							</HoverTooltip>
						) : null}
						{agent.modelLabel ? (
							<span className="truncate font-mono text-[10px] text-faint">
								{agent.modelLabel}
								{agent.thinking ? ` · ${agent.thinking}` : ""}
							</span>
						) : null}
					</div>
					{agent.description ? (
						<p className="truncate text-[11.5px] text-muted-foreground" title={agent.description}>
							{agent.description}
						</p>
					) : null}
				</div>

				<HoverTooltip>
					<TooltipTrigger
						render={
							<Button
								variant="ghost"
								size="icon-xs"
								className="shrink-0 opacity-60 group-hover/agent:opacity-100"
								aria-label={`Open ${agentName(agent.id)}`}
								onClick={(e) => {
									e.stopPropagation();
									onOpenConversation(agent.id, agent.activeWork[0]?.session ?? "main");
								}}
							/>
						}
					>
						<ArrowUpRightIcon className="size-3.5" />
					</TooltipTrigger>
					<TooltipContent side="top">Open {agentName(agent.id)}</TooltipContent>
				</HoverTooltip>
			</div>

			{/* Live work blocks */}
			{agent.activeWork.length > 0 ? (
				<div className="flex flex-col gap-1.5">
					{agent.activeWork.map((w) => (
						<WorkBlock
							key={w.jobId ?? `${w.session}:swarm`}
							agentId={agent.id}
							work={w}
							now={now}
							selectedJobId={selectedJobId}
							onSelectJob={onSelectJob}
							onOpenConversation={onOpenConversation}
							onApprove={onApprove}
						/>
					))}
				</div>
			) : agent.recentRuns.length > 0 ? (
				<div className="flex flex-col gap-1">
					{agent.recentRuns.map((r) => (
						<button
							key={r.jobId}
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								onSelectJob(r.jobId);
							}}
							onDoubleClick={(e) => {
								e.stopPropagation();
								onOpenConversation(agent.id, r.session);
							}}
							className={cn(
								"flex min-w-0 items-center gap-1.5 rounded border border-line-soft/70 bg-muted/30 px-2 py-1 text-start text-[11px] transition-colors hover:bg-muted/70",
								selectedJobId === r.jobId && "border-border bg-active-fill",
							)}
						>
							{r.failed ? <CircleXIcon className="size-3 shrink-0 text-destructive" /> : <CircleCheckIcon className="size-3 shrink-0 text-add" />}
							<span className="min-w-0 flex-1 truncate text-muted-foreground">{r.label}</span>
							{r.failed && r.error ? <span className="max-w-36 truncate text-destructive">{r.error}</span> : null}
							<span className="shrink-0 text-[10.5px] text-faint tabular-nums">{formatElapsed(r.elapsedMs)}</span>
						</button>
					))}
				</div>
			) : null}

			{/* Conversations strip + capabilities footer */}
			<div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
				<div className="flex min-w-0 flex-wrap items-center gap-1">
					{agent.conversations.slice(0, 3).map((c) => (
						<button
							key={c.session}
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								onOpenConversation(agent.id, c.session);
							}}
							className="inline-flex max-w-36 items-center gap-1 rounded border border-line-soft bg-background px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
							title={c.worktreeBranch ? `${c.title} (${c.worktreeBranch})` : c.title}
						>
							{c.busy ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" /> : null}
							<span className="truncate">{c.title}</span>
						</button>
					))}
				</div>

				{(agent.servers.length > 0 || agent.skills.length > 0 || agent.sources.length > 0 || agent.schedules.length > 0) ? (
					<div className="flex shrink-0 items-center gap-2 text-[10.5px] text-faint tabular-nums">
						{agent.sources.length > 0 ? (
							<span className="inline-flex items-center gap-0.5" title={`Sources: ${agent.sources.join(", ")}`}>
								<RadioIcon className="size-3" />
								{agent.sources.length}
							</span>
						) : null}
						{agent.schedules.length > 0 ? (
							<span className="inline-flex items-center gap-0.5" title={`Schedules: ${agent.schedules.join(", ")}`}>
								<ClockIcon className="size-3" />
								{agent.schedules.length}
							</span>
						) : null}
						{agent.servers.length > 0 ? (
							<span className="inline-flex items-center gap-0.5" title={`MCP: ${agent.servers.join(", ")}`}>
								<PlugIcon className="size-3" />
								{agent.servers.length}
							</span>
						) : null}
						{agent.skills.length > 0 ? (
							<span className="inline-flex items-center gap-0.5" title={`Skills: ${agent.skills.join(", ")}`}>
								<SparklesIcon className="size-3" />
								{agent.skills.length}
							</span>
						) : null}
					</div>
				) : null}
			</div>
		</article>
	);
});

// ---- Triggers & Boards & Resources rails ------------------------------------------------------

function TriggersRail({
	sources,
	schedules,
	now,
	hoveredAgent,
	onHover,
}: {
	sources: ReadonlyArray<TriggerSourceItem>;
	schedules: ReadonlyArray<TriggerScheduleItem>;
	now: number;
	hoveredAgent?: string;
	onHover: (hover: HoverLink) => void;
}) {
	if (!sources.length && !schedules.length) return null;
	return (
		<section data-slot="agents-triggers" className="flex flex-col gap-2">
			<div className="flex items-center justify-between px-0.5 text-xs font-medium text-muted-foreground">
				<span>Triggers</span>
				<span className="text-[11px] text-faint tabular-nums">{sources.length + schedules.length}</span>
			</div>
			<div className="flex flex-col gap-1.5">
				{sources.map((src) => {
					const linked = hoveredAgent ? src.agents.includes(hoveredAgent) : false;
					const dimmed = Boolean(hoveredAgent && !linked);
					return (
						<div
							key={src.id}
							onMouseEnter={() => onHover({ k: "agents", ids: new Set(src.agents) })}
							onMouseLeave={() => onHover(undefined)}
							className={cn(
								"flex flex-col gap-1 rounded-md border border-line-soft bg-card px-2.5 py-2 text-xs transition-colors",
								linked && "border-info/50 bg-secondary",
								dimmed && "opacity-50",
							)}
						>
							<div className="flex items-center gap-1.5">
								{src.failing ? <CircleAlertIcon className="size-3 shrink-0 text-destructive" /> : <RadioIcon className="size-3 shrink-0 text-muted-foreground" />}
								<span className="min-w-0 flex-1 truncate font-medium text-foreground">{src.name}</span>
								{src.type ? <span className="text-[10px] text-faint">{src.type}</span> : null}
							</div>
							<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
								<span className="truncate">{src.agents.length ? `→ ${src.agents.join(", ")}` : "No subscribers"}</span>
								{src.events > 0 ? <span className="shrink-0 text-[10.5px] text-faint tabular-nums">{src.events}</span> : null}
							</div>
						</div>
					);
				})}
				{schedules.map((sc) => {
					const linked = Boolean(hoveredAgent && sc.agent === hoveredAgent);
					const dimmed = Boolean(hoveredAgent && !linked);
					return (
						<div
							key={sc.name}
							onMouseEnter={() => onHover(sc.agent ? { k: "agents", ids: new Set([sc.agent]) } : undefined)}
							onMouseLeave={() => onHover(undefined)}
							className={cn(
								"flex flex-col gap-1 rounded-md border border-line-soft bg-card px-2.5 py-2 text-xs transition-colors",
								linked && "border-info/50 bg-secondary",
								dimmed && "opacity-50",
							)}
						>
							<div className="flex items-center gap-1.5">
								<ClockIcon className="size-3 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate font-medium text-foreground">{sc.name}</span>
								{sc.nextAt !== undefined ? <span className="shrink-0 text-[10.5px] text-info tabular-nums">{inTime(sc.nextAt, now)}</span> : null}
							</div>
							<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
								<span className="truncate">{sc.agent ? `→ ${agentName(sc.agent)}` : "global"}</span>
								{sc.when ? <span className="truncate font-mono text-[10px] text-faint">{sc.when}</span> : null}
							</div>
						</div>
					);
				})}
			</div>
		</section>
	);
}

function BoardsAndResourcesRail({
	boards,
	resources,
	hoveredAgent,
	selectedBoard,
	onHover,
	onSelectBoard,
}: {
	boards: ReadonlyArray<BoardOpCard>;
	resources: ReadonlyArray<FleetResourceItem>;
	hoveredAgent?: string;
	selectedBoard?: { id: number; task?: number };
	onHover: (hover: HoverLink) => void;
	onSelectBoard: (boardId: number, taskId?: number) => void;
}) {
	if (!boards.length && !resources.length) return null;
	return (
		<div className="flex flex-col gap-4">
			{boards.length > 0 ? (
				<section data-slot="agents-boards" className="flex flex-col gap-2">
					<div className="flex items-center justify-between px-0.5 text-xs font-medium text-muted-foreground">
						<span>Boards</span>
						<span className="text-[11px] text-faint tabular-nums">{boards.length}</span>
					</div>
					<div className="flex flex-col gap-2">
						{boards.map((b) => {
							const total = b.counts.done + b.counts.taken + b.counts.blocked + b.counts.failed + b.counts.open;
							const linked = Boolean(hoveredAgent && b.agent === hoveredAgent);
							const dimmed = Boolean(hoveredAgent && !linked);
							const isSelected = selectedBoard?.id === b.id && selectedBoard.task === undefined;
							return (
								<div
									key={b.id}
									onMouseEnter={() => onHover(b.agent ? { k: "agents", ids: new Set([b.agent]) } : undefined)}
									onMouseLeave={() => onHover(undefined)}
									onClick={() => onSelectBoard(b.id)}
									className={cn(
										"flex cursor-pointer flex-col gap-1.5 rounded-lg border border-line-soft bg-card p-2.5 transition-colors hover:bg-secondary/60",
										isSelected && "border-border bg-active-fill hover:bg-active-fill",
										linked && !isSelected && "border-info/50 bg-secondary",
										dimmed && "opacity-50",
									)}
								>
									<div className="flex items-center gap-1.5 text-xs">
										<ClipboardListIcon className="size-3.5 shrink-0 text-muted-foreground" />
										<span className="min-w-0 flex-1 truncate font-medium text-foreground" title={b.label}>
											{b.label}
										</span>
										<span className="shrink-0 font-mono text-[10.5px] text-faint tabular-nums">
											{b.counts.done}/{total}
										</span>
									</div>
									<div aria-hidden className="flex h-1 w-full gap-0.5">
										{b.segments.map((tone, i) => (
											<span key={i} className={cn("flex-1 rounded-full", SEGMENT_CLASS[tone])} />
										))}
									</div>
									{b.tasks.length > 0 ? (
										<div className="flex flex-col gap-0.5 pt-0.5">
											{b.tasks.map((t) => (
												<button
													key={t.id}
													type="button"
													onClick={(e) => {
														e.stopPropagation();
														onSelectBoard(b.id, t.id);
													}}
													className={cn(
														"flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-start text-[11px] transition-colors hover:bg-muted",
														selectedBoard?.id === b.id && selectedBoard.task === t.id && "bg-active-fill",
													)}
												>
													<span
														aria-hidden
														className={cn(
															"size-1.5 shrink-0 rounded-full",
															t.state === "done" && "bg-primary",
															t.state === "taken" && "bg-info",
															t.state === "blocked" && "bg-warn",
															t.state === "failed" && "bg-destructive",
															(t.state === "open" || !t.state) && "bg-border",
														)}
													/>
													<span className="shrink-0 font-mono text-[10px] text-faint tabular-nums">#{t.id}</span>
													<span className="min-w-0 flex-1 truncate text-muted-foreground">{t.text}</span>
													{t.progressLabel ? <span className="shrink-0 font-mono text-[10px] text-info tabular-nums">{t.progressLabel}</span> : null}
												</button>
											))}
										</div>
									) : null}
								</div>
							);
						})}
					</div>
				</section>
			) : null}

			{resources.length > 0 ? (
				<section data-slot="agents-resources" className="flex flex-col gap-2">
					<div className="flex items-center justify-between px-0.5 text-xs font-medium text-muted-foreground">
						<span>Tools &amp; skills</span>
						<span className="text-[11px] text-faint tabular-nums">{resources.length}</span>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{resources.slice(0, 24).map((r) => {
							const linked = Boolean(hoveredAgent && r.agents.includes(hoveredAgent));
							const dimmed = Boolean(hoveredAgent && !linked);
							return (
								<span
									key={`${r.kind}:${r.name}`}
									onMouseEnter={() => onHover({ k: "agents", ids: new Set(r.agents) })}
									onMouseLeave={() => onHover(undefined)}
									title={`${r.kind === "mcp" ? "MCP server" : "Skill"} · used by ${r.agents.join(", ")}`}
									className={cn(
										"inline-flex items-center gap-1 rounded-md border border-line-soft bg-card px-2 py-1 text-[11px] text-muted-foreground transition-colors",
										r.activeNow && "border-info/50 text-info",
										linked && "border-info/60 bg-secondary text-foreground",
										dimmed && "opacity-45",
									)}
								>
									{r.kind === "mcp" ? <WrenchIcon className="size-3 shrink-0" /> : <SparklesIcon className="size-3 shrink-0" />}
									<span className="max-w-28 truncate">{r.name}</span>
									<span className="text-[10px] text-faint tabular-nums">{r.agents.length}</span>
								</span>
							);
						})}
					</div>
				</section>
			) : null}
		</div>
	);
}

// ---- Presentational AgentsBoard (for live view + Storybook) -----------------------------------

const AGENTS_FILTER_KEY = "pine.views.agents.filter";
const VALID_AGENT_FILTERS = new Set<AgentsFilter>(["all", "working", "attention", "idle"]);

function loadAgentsFilter(): AgentsFilter {
	try {
		const raw = localStorage.getItem(AGENTS_FILTER_KEY) as AgentsFilter | null;
		return raw && VALID_AGENT_FILTERS.has(raw) ? raw : "all";
	} catch {
		return "all";
	}
}

export interface AgentsBoardProps {
	agents: ReadonlyArray<AgentOpCard>;
	sources: ReadonlyArray<TriggerSourceItem>;
	schedules: ReadonlyArray<TriggerScheduleItem>;
	boards: ReadonlyArray<BoardOpCard>;
	resources: ReadonlyArray<FleetResourceItem>;
	stats: AgentsStats;
	filter?: AgentsFilter;
	onFilterChange?: (filter: AgentsFilter) => void;
	loading?: boolean;
	now?: number;
	selectedAgentId?: string;
	selectedJobId?: number;
	selectedBoard?: { id: number; task?: number };
	onSelectAgent: (id: string) => void;
	onSelectJob: (jobId: number) => void;
	onSelectBoard: (boardId: number, taskId?: number) => void;
	onOpenConversation: (agent: string, session: string) => void;
	onApprove: (askId: string) => void;
}

export function AgentsBoard({
	agents,
	sources,
	schedules,
	boards,
	resources,
	stats,
	filter: controlledFilter,
	onFilterChange,
	loading = false,
	now = Date.now(),
	selectedAgentId,
	selectedJobId,
	selectedBoard,
	onSelectAgent,
	onSelectJob,
	onSelectBoard,
	onOpenConversation,
	onApprove,
}: AgentsBoardProps) {
	const [localFilter, setLocalFilter] = useState<AgentsFilter>("all");
	const filter = controlledFilter ?? localFilter;
	const setFilter = (next: AgentsFilter) => {
		if (onFilterChange) onFilterChange(next);
		else setLocalFilter(next);
	};
	const [hover, setHover] = useState<HoverLink>();

	const visibleAgents = useMemo(() => {
		return agents.filter((a) => {
			if (filter === "working") return a.status === "working" || a.status === "swarm";
			if (filter === "attention") return a.status === "asking" || a.status === "error";
			if (filter === "idle") return a.status === "idle";
			return true;
		});
	}, [agents, filter]);

	const hasTriggers = sources.length > 0 || schedules.length > 0;
	const hasRightRail = boards.length > 0 || resources.length > 0;
	const hoveredAgent = hover?.k === "agent" ? hover.id : undefined;
	const highlightedAgents = hover?.k === "agents" ? hover.ids : undefined;

	return (
		<div data-slot="agents-view" className="@container flex size-full min-h-0 flex-col bg-background">
			{/* Top filter & fleet telemetry bar */}
			<div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line-soft px-3 py-1.5">
				<ToggleGroup
					size="sm"
					variant="outline"
					spacing={0}
					aria-label="Filter agents"
					value={[filter]}
					onValueChange={(next) => next[0] && setFilter(next[0] as AgentsFilter)}
				>
					<ToggleGroupItem value="all" className="h-6 gap-1 px-2 text-xs">
						All <span className="text-[10.5px] text-faint tabular-nums">{stats.total}</span>
					</ToggleGroupItem>
					<ToggleGroupItem value="working" className="h-6 gap-1 px-2 text-xs">
						Working <span className="text-[10.5px] text-faint tabular-nums">{stats.working}</span>
					</ToggleGroupItem>
					{stats.attention > 0 || filter === "attention" ? (
						<ToggleGroupItem value="attention" className="h-6 gap-1 px-2 text-xs">
							Attention <span className="text-[10.5px] text-warn-ink tabular-nums">{stats.attention}</span>
						</ToggleGroupItem>
					) : null}
					<ToggleGroupItem value="idle" className="h-6 gap-1 px-2 text-xs">
						Idle <span className="text-[10.5px] text-faint tabular-nums">{stats.idle}</span>
					</ToggleGroupItem>
				</ToggleGroup>

				<span className="min-w-0 flex-1" />

				<div className="hidden items-center gap-3 text-xs text-muted-foreground tabular-nums @[520px]:flex">
					<span className="inline-flex items-center gap-1.5">
						<span aria-hidden className="size-1.5 rounded-full bg-primary" />
						<strong className="font-medium text-foreground">{stats.working}</strong> working
					</span>
					{stats.subagents > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="size-1.5 rounded-full bg-info" />
							<strong className="font-medium text-foreground">{stats.subagents}</strong> sub-agents
						</span>
					) : null}
					{stats.boards > 0 ? (
						<span>
							<strong className="font-medium text-foreground">{stats.boards}</strong> {stats.boards === 1 ? "board" : "boards"}
						</span>
					) : null}
					{stats.triggers > 0 ? (
						<span>
							<strong className="font-medium text-foreground">{stats.triggers}</strong> {stats.triggers === 1 ? "trigger" : "triggers"}
						</span>
					) : null}
				</div>
			</div>

			{/* Main scrollable topology & operations grid */}
			<ScrollArea className="min-h-0 flex-1 *:data-[slot=scroll-area-viewport]:scroll-fade">
				<div className="p-3">
					{loading && !agents.length ? (
						<div data-slot="agents-view-skeleton" className="grid grid-cols-1 gap-3 @[680px]:grid-cols-2">
							{[0, 1, 2, 3].map((i) => (
								<div key={i} className="flex flex-col gap-2 rounded-lg border border-line-soft bg-card p-3">
									<div className="flex items-center gap-2">
										<Skeleton className="size-6 rounded-md" />
										<Skeleton className="h-3.5 w-28" />
									</div>
									<Skeleton className="h-14 w-full rounded-md" />
									<Skeleton className="h-3 w-1/2" />
								</div>
							))}
						</div>
					) : !visibleAgents.length ? (
						<Empty className="py-10">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<BotIcon />
								</EmptyMedia>
								<EmptyTitle>{filter === "all" ? "No agents configured" : `No ${filter} agents`}</EmptyTitle>
								<EmptyDescription>
									{filter === "all" ? "Create an agent in Settings to see its live status and wiring here." : "Switch back to All to see every agent."}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : (
						<div
							className={cn(
								"grid grid-cols-1 items-start gap-4",
								hasTriggers && hasRightRail
									? "@[960px]:grid-cols-[208px_minmax(0,1fr)_248px]"
									: hasTriggers
										? "@[820px]:grid-cols-[216px_minmax(0,1fr)]"
										: hasRightRail
											? "@[820px]:grid-cols-[minmax(0,1fr)_256px]"
											: "",
							)}
						>
							{hasTriggers ? (
								<div className="order-2 @[820px]:order-1">
									<TriggersRail sources={sources} schedules={schedules} now={now} hoveredAgent={hoveredAgent} onHover={setHover} />
								</div>
							) : null}

							<section className="order-1 flex min-w-0 flex-col gap-2.5 @[820px]:order-2">
								<div className="grid grid-cols-1 gap-2.5 @[620px]:grid-cols-2 @[960px]:grid-cols-1 @[1280px]:grid-cols-2">
									{visibleAgents.map((agent) => (
										<AgentCard
											key={agent.id}
											agent={agent}
											now={now}
											selected={selectedAgentId === agent.id && selectedJobId === undefined}
											highlighted={Boolean(highlightedAgents?.has(agent.id))}
											dimmed={Boolean(highlightedAgents && !highlightedAgents.has(agent.id))}
											selectedJobId={selectedJobId}
											onHover={setHover}
											onSelectAgent={() => onSelectAgent(agent.id)}
											onSelectJob={onSelectJob}
											onOpenConversation={onOpenConversation}
											onApprove={onApprove}
										/>
									))}
								</div>
							</section>

							{hasRightRail ? (
								<div className="order-3">
									<BoardsAndResourcesRail
										boards={boards}
										resources={resources}
										hoveredAgent={hoveredAgent}
										selectedBoard={selectedBoard}
										onHover={setHover}
										onSelectBoard={onSelectBoard}
									/>
								</div>
							) : null}
						</div>
					)}
				</div>
			</ScrollArea>
		</div>
	);
}

// ---- Connected live AgentsView ----------------------------------------------------------------

export function AgentsView({
	world,
	worldVersion,
	seeded,
	colorOf,
	holdings,
	selectedAgentId,
	selectedJobId,
	selectedBoard,
	onSelectAgent,
	onSelectJob,
	onSelectBoard,
}: {
	world: World;
	worldVersion: number;
	seeded: boolean;
	colorOf: (agent: string) => string;
	holdings: ReadonlyMap<string, Holdings>;
	selectedAgentId?: string;
	selectedJobId?: number;
	selectedBoard?: { id: number; task?: number };
	onSelectAgent: (id: string) => void;
	onSelectJob: (jobId: number) => void;
	onSelectBoard: (boardId: number, taskId?: number) => void;
}) {
	const s = useModel(store);
	const [filter, setFilterState] = useState<AgentsFilter>(loadAgentsFilter);
	const [todosByKey, setTodosByKey] = useState<Map<string, readonly Todo[]>>(() => new Map());

	const setFilter = (next: AgentsFilter) => {
		setFilterState(next);
		try {
			localStorage.setItem(AGENTS_FILTER_KEY, next);
		} catch {
			// Storage may be unavailable in private browsing.
		}
	};
	const [goalsByKey, setGoalsByKey] = useState<Map<string, GoalInfo>>(() => new Map());
	const [swarmsByKey, setSwarmsByKey] = useState<Map<string, SwarmInfo>>(() => new Map());
	const [boardDetails, setBoardDetails] = useState<Map<number, BoardView>>(() => new Map());
	const [now, setNow] = useState(() => Date.now());
	const boardStamps = useRef(new Map<number, string>());
	const inFlightBoards = useRef(new Set<number>());

	// Keep /work (todos, goals, swarms) fresh while AgentsView is open.
	useEffect(() => {
		let gone = false;
		const loadWork = () => {
			void api.work().then(
				(w) => {
					if (gone) return;
					const nextTodos = new Map<string, readonly Todo[]>();
					for (const entry of w.todos) nextTodos.set(`${entry.agent}:${entry.session}`, entry.items);
					const nextGoals = new Map<string, GoalInfo>();
					for (const g of w.goals) nextGoals.set(`${g.agent}:${g.session}`, g);
					const nextSwarms = new Map<string, SwarmInfo>();
					for (const sw of w.swarms) nextSwarms.set(`${sw.agent}:${sw.session}`, sw);
					setTodosByKey(nextTodos);
					setGoalsByKey(nextGoals);
					setSwarmsByKey(nextSwarms);
				},
				() => undefined,
			);
		};
		loadWork();
		const id = window.setInterval(() => {
			if (!document.hidden && store.focused) loadWork();
		}, 6000);
		return () => {
			gone = true;
			window.clearInterval(id);
		};
	}, [worldVersion, s.home, s.service.host]);

	// Fetch real task text for up to 6 boards whenever a board's counts/tasks change.
	const boardSig = world.boards
		.slice(0, 6)
		.map((b) => `${b.id}:${b.counts.open}:${b.counts.taken}:${b.counts.blocked}:${b.counts.done}:${b.counts.failed}`)
		.join("|");

	useEffect(() => {
		let gone = false;
		for (const b of world.boards.slice(0, 6)) {
			const stamp = `${b.counts.open}:${b.counts.taken}:${b.counts.blocked}:${b.counts.done}:${b.counts.failed}`;
			if (boardStamps.current.get(b.id) === stamp || inFlightBoards.current.has(b.id)) continue;
			inFlightBoards.current.add(b.id);
			void api
				.board(b.id)
				.then((detail) => {
					if (gone) return;
					boardStamps.current.set(b.id, stamp);
					setBoardDetails((prev) => new Map(prev).set(b.id, detail));
				})
				.catch(() => undefined)
				.finally(() => inFlightBoards.current.delete(b.id));
		}
		return () => {
			gone = true;
		};
	}, [boardSig]);

	const model = useMemo(
		() =>
			buildAgentsView({
				world,
				now,
				agents: s.agents,
				colorOf,
				holdings,
				conversations: s.conversations,
				titleOf: (a, sess) => s.titleOf(a, sess),
				tabs: s.tabs,
				todosByKey,
				goalsByKey,
				swarmsByKey,
				boardDetails,
			}),
		[world, worldVersion, now, s.agents, colorOf, holdings, s.conversations, s.tabs, todosByKey, goalsByKey, swarmsByKey, boardDetails],
	);

	// Tick once per second while any agent is working or a schedule countdown is visible.
	const needsTick = model.stats.working > 0 || model.stats.attention > 0 || model.schedules.some((sc) => sc.nextAt !== undefined);
	useEffect(() => {
		if (!needsTick) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [needsTick]);

	return (
		<AgentsBoard
			agents={model.agents}
			sources={model.sources}
			schedules={model.schedules}
			boards={model.boards}
			resources={model.resources}
			stats={model.stats}
			filter={filter}
			onFilterChange={setFilter}
			loading={!seeded}
			now={now}
			selectedAgentId={selectedAgentId}
			selectedJobId={selectedJobId}
			selectedBoard={selectedBoard}
			onSelectAgent={onSelectAgent}
			onSelectJob={onSelectJob}
			onSelectBoard={onSelectBoard}
			onOpenConversation={(agent, session) => {
				void store.openTab(agent, session, true, true, undefined, false, true);
			}}
			onApprove={(askId) => store.ask(askId)}
		/>
	);
}
