import { cn } from "cn";
import { ChevronDownIcon, CircleCheckIcon, CircleDotIcon, CircleIcon, ListChecksIcon } from "lucide-react";
import { type ComponentProps, useRef, useState } from "react";
import { FROSTED_POPOVER_SURFACE } from "@/components/conversation-preview";
import { useCanHover } from "@/components/hover-tooltip";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";

export interface StepItem {
	text: string;
	status: string;
}

export interface StepsCapsuleProps {
	items: readonly StepItem[];
	/** Whether the conversation is actively working (animates the in-progress indicator). */
	live: boolean;
	/** Opens the popover initially (Storybook). */
	defaultOpen?: boolean;
}

export interface StepsPillProps {
	items: readonly StepItem[];
	/** Whether the conversation is actively working (animates the in-progress indicator). */
	live: boolean;
	className?: string;
}

const STEPPED_PULSE = "[animation:pulse_2s_steps(4,jump-none)_infinite] motion-reduce:animate-none";
const STEPS_LIST_CLASS = cn(SCROLL_LIST_CLASS, "flex max-h-72 min-h-0 flex-col");
const PROGRESS_STYLE = "**:data-[slot=progress-track]:bg-foreground/15 **:data-[slot=progress-indicator]:rounded-full";

function summarizeSteps(items: readonly StepItem[], live: boolean) {
	const total = items.length;
	const done = items.filter((t) => t.status === "done").length;
	const pct = total ? Math.round((done / total) * 100) : 0;
	const allDone = total > 0 && done === total;
	const active = items.find((t) => t.status === "in_progress");
	const summaryItem = active ?? items.find((t) => t.status !== "done");
	const doing = (t: StepItem) => t.status === "in_progress" && live;
	const running = items.some(doing);
	const label = allDone
		? `Steps: all ${total} done`
		: summaryItem
			? `Steps: ${done} of ${total} done — ${summaryItem.text}`
			: `Steps: ${done} of ${total} done`;
	return { total, done, pct, allDone, active, summaryItem, doing, running, label };
}

/**
 * Read-only rounded steps capsule (no popover or chevron) for non-interactive surfaces such as
 * `ConversationPreview`. Mirrors `StepsCapsule`'s visual grammar: status icon, count badge,
 * truncated current step, and mini progress track.
 */
export function StepsPill({ items, live, className }: StepsPillProps) {
	if (!items.length) return null;
	const { total, done, pct, allDone, active, summaryItem, running, label } = summarizeSteps(items, live);

	return (
		<div
			data-slot="steps-pill"
			data-state={running ? "running" : allDone ? "done" : "idle"}
			aria-label={label}
			className={cn(
				"flex h-7 min-w-0 items-center gap-1.5 overflow-hidden rounded-full border border-border bg-background/80 px-2.5 text-xs text-foreground",
				className,
			)}
		>
			{allDone ? (
				<CircleCheckIcon className="size-3.5 shrink-0 text-primary" />
			) : active ? (
				<CircleDotIcon className={cn("size-3.5 shrink-0 text-primary", running && STEPPED_PULSE)} />
			) : (
				<ListChecksIcon className="size-3.5 shrink-0 text-muted-foreground" />
			)}
			<Badge
				variant="secondary"
				className={cn(
					"h-[18px] shrink-0 px-1.5 text-[10px] tabular-nums",
					allDone || active ? "bg-primary/15 text-primary" : "text-muted-foreground",
				)}
			>
				{done}/{total}
			</Badge>
			<span className={cn("min-w-0 flex-1 truncate", allDone ? "text-muted-foreground" : "text-foreground")}>
				{allDone ? "All steps done" : summaryItem?.text}
			</span>
			<Progress value={pct} aria-hidden className={cn("w-6 shrink-0", PROGRESS_STYLE)} />
		</div>
	);
}

/**
 * Compact rounded capsule inside `ConvHead` showing the conversation's step progress (`done/total`,
 * active step title on wide panes, mini progress track). Hovering opens the frosted checklist
 * popover; clicking latches it open until dismissed (outside click, Escape, or a second click).
 * On touch screens a tap toggles the same popover.
 */
export function StepsCapsule({ items, live, defaultOpen = false }: StepsCapsuleProps) {
	const canHover = useCanHover();
	const [open, setOpen] = useState(defaultOpen);
	const [pinned, setPinned] = useState(defaultOpen);
	const current = useRef<HTMLSpanElement>(null);

	if (!items.length) return null;

	const { total, done, pct, allDone, active, summaryItem, doing, running, label } = summarizeSteps(items, live);

	const onOpenChange: NonNullable<ComponentProps<typeof Popover>["onOpenChange"]> = (next, details) => {
		if (details.reason === "trigger-press") {
			if (!pinned) {
				setPinned(true);
				setOpen(true);
			} else {
				setPinned(false);
				setOpen(false);
			}
			return;
		}
		if (details.reason === "trigger-hover") {
			if (!next && pinned) return;
			setOpen(next);
			return;
		}
		setPinned(false);
		setOpen(next);
	};

	// Position just this list on opening. Live progress must not pull a reader away from another step.
	const revealCurrent = (opened: boolean) => {
		const row = current.current;
		const list = row?.closest('[data-slot="scroll-area-viewport"]');
		if (!opened || !row || !list) return;
		const bounds = list.getBoundingClientRect();
		const { top, bottom, height } = row.getBoundingClientRect();
		if (bottom > bounds.bottom - 16) list.scrollTop += top - bounds.top - Math.max(0, (bounds.height - height) / 2);
	};

	const trigger = (
		<Button
			variant={allDone && !pinned ? "ghost" : "outline"}
			size="sm"
			data-slot="steps-capsule"
			data-state={running ? "running" : allDone ? "done" : "idle"}
			data-pinned={pinned || undefined}
			aria-label={label}
			title={summaryItem?.text ?? label}
			className={cn(
				"min-w-0 shrink rounded-full font-normal @max-sm:px-1",
				allDone
					? "text-muted-foreground"
					: "max-w-52 gap-1.5 overflow-hidden @xl:max-w-72 @2xl:max-w-92",
				pinned && "border-primary/50 text-foreground",
			)}
			onClick={() => {
				// Clicking while hover-opened within Base UI's patient-click window skips onOpenChange: latch here.
				if (open && !pinned) {
					setPinned(true);
					setOpen(true);
				}
			}}
		>
			{allDone ? (
				<>
					<CircleCheckIcon className="hidden text-primary @sm:block" />
					<span className="truncate tabular-nums">
						{done}/{total}
					</span>
				</>
			) : (
				<>
					{active ? (
						<CircleDotIcon className={cn("hidden text-primary @sm:block", running && STEPPED_PULSE)} />
					) : (
						<ListChecksIcon className="hidden text-muted-foreground @sm:block" />
					)}
					<Badge
						variant="secondary"
						className={cn(
							"h-[18px] min-w-0 shrink px-1.5 text-[11px] tabular-nums @max-sm:px-1",
							active ? "bg-primary/15 text-primary" : "text-muted-foreground",
						)}
					>
						{done}/{total}
					</Badge>
					{summaryItem ? <span className="hidden min-w-0 flex-1 truncate text-foreground @lg:inline">{summaryItem.text}</span> : null}
					<Progress value={pct} aria-hidden className={cn("hidden w-6 shrink-0 @xl:flex", PROGRESS_STYLE)} />
					<ChevronDownIcon className={cn("hidden text-muted-foreground transition-transform @md:block", open && "rotate-180")} />
				</>
			)}
		</Button>
	);

	return (
		<Popover open={open} onOpenChange={onOpenChange} onOpenChangeComplete={revealCurrent}>
			<PopoverTrigger openOnHover={canHover && !pinned} delay={180} closeDelay={150} render={trigger} />
			<PopoverContent
				data-steps-card=""
				className={cn("max-h-(--available-height) w-fit max-w-[calc(100vw-1rem)] p-3 text-xs ring-0", FROSTED_POPOVER_SURFACE)}
			>
				<Progress value={pct} className={cn("gap-2", PROGRESS_STYLE)}>
					<ProgressLabel className="inline-flex items-center gap-2 text-xs">
						<ListChecksIcon className={cn("size-3.5 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
						Steps
					</ProgressLabel>
					<ProgressValue className="text-xs">{() => `${done} of ${total} done`}</ProgressValue>
				</Progress>
				<ScrollArea className={STEPS_LIST_CLASS}>
					<ScrollContent className="in-data-has-overflow-y:pe-2.5">
						<Trace className="gap-1.5">
							{items.map((t, i) => {
								const activeStep = t.status === "in_progress";
								const activeLive = doing(t);
								return (
									<TraceLine
										key={i}
										ref={t === summaryItem ? current : undefined}
										status={activeLive ? "running" : t.status === "done" ? undefined : "pending"}
										className={cn(
											"items-start text-xs leading-snug data-[status=pending]:opacity-100",
											activeStep && "font-medium text-foreground",
										)}
									>
										<TraceIcon className={cn("size-3.5 [&_svg:not([class*='size-'])]:size-3.5", activeStep && "text-primary")}>
											{t.status === "done" ? (
												<CircleCheckIcon />
											) : activeStep ? (
												<CircleDotIcon className={cn(activeLive && STEPPED_PULSE)} />
											) : (
												<CircleIcon />
											)}
										</TraceIcon>
										<TraceTitle
											title={t.text}
											className="bg-none! wrap-anywhere whitespace-normal select-text [-webkit-text-fill-color:currentColor]!"
										>
											{t.text}
										</TraceTitle>
									</TraceLine>
								);
							})}
						</Trace>
					</ScrollContent>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
