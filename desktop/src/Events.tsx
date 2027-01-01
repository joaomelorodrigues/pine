// The event log: everything pine publishes, as it happens. A line is a collapsible: it opens, by click or key, to its whole payload.
import { AudioLinesIcon, CircleAlertIcon, PlayIcon, SearchIcon, SquareIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { MessageScrollArea, MessageScrollContent, MessageScrollViewport } from "@/components/message-scroll-area";
import { MessageScrollerButton, MessageScrollerItem, MessageScrollerProvider } from "@/components/ui/message-scroller";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Printed } from "@/components/printed";
import { useEffect, useState } from "react";
import type { PineEvent } from "./api.ts";
import { store, type Tab, useModel } from "./model.ts";
import { matchesAllWords } from "./search.ts";
import { short } from "./text.ts";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** "agent/#" fits every topic under agent; "+" fits one level; plain words match case-insensitively across topic, source, and payload. */
function fits(pattern: string, e: PineEvent): boolean {
	const p = pattern.trim();
	if (!p) return true;
	if (!/[#+/]/.test(p)) return matchesAllWords(p, e.topic, e.source, JSON.stringify(e.payload ?? ""));
	const want = p.split("/");
	const have = e.topic.split("/");
	for (let i = 0; i < want.length; i++) {
		if (want[i] === "#") return true;
		if (have[i] === undefined || (want[i] !== "+" && want[i] !== have[i])) return false;
	}
	return want.length === have.length;
}

// Live-only events share id 0. Their sequence stays with them as older rows drop out.
const eventKey = (e: PineEvent) => e.id || `live:${e.ts}:${e.seq}`;

export function Events({ tab }: { tab: Tab }) {
	const { logFilter } = useModel(tab);
	const [open, setOpen] = useState<ReturnType<typeof eventKey>>();
	const [frozen, setFrozen] = useState<PineEvent[]>();
	const source = frozen ?? tab.log;
	const shown = source.filter((e) => fits(logFilter, e)).slice(-600);
	const expanded = open !== undefined && shown.some((e) => eventKey(e) === open);
	useEffect(() => {
		if (!expanded) setOpen(undefined);
	}, [expanded]);
	const clear = () => {
		tab.log = [];
		if (frozen) setFrozen([]);
		tab.touch();
	};
	return (
		<div className="@container/events flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background text-sm">
			<div className="flex flex-none flex-wrap items-center gap-2 border-b border-line-soft px-4 py-2.5">
				<InputGroup className="max-w-90 grow basis-72">
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput aria-label="Filter the events" placeholder="Filter by word or topic (agent/#)" value={logFilter} onChange={(e) => {
						tab.logFilter = e.target.value;
						tab.touch();
					}} spellCheck={false} />
				</InputGroup>
				<div className="flex grow flex-wrap items-center justify-between gap-2">
					<span className="text-muted-foreground tabular-nums">{shown.length} shown · text deltas are hidden</span>
					<div className="flex items-center gap-2">
						<Button variant="outline" size="xs" onClick={() => setFrozen(frozen ? undefined : [...tab.log])}>{frozen ? <PlayIcon data-icon="inline-start" /> : <SquareIcon data-icon="inline-start" />}{frozen ? "Follow" : "Pause"}</Button>
						<Button variant="outline" size="xs" data-action="publish" onClick={() => store.setPublishing(true)}><ZapIcon data-icon="inline-start" />Publish…</Button>
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Clear the view" onClick={clear} />}><Trash2Icon /></TooltipTrigger>
							<TooltipContent>Clear the view</TooltipContent>
						</HoverTooltip>
					</div>
				</div>
			</div>
			{/* The log follows its end while it is scrolled to there, and holds still while a line is open. Each line
			    is an item of the scroller, held at a line's height (not a message's) while it is out of sight. */}
			<MessageScrollerProvider autoScroll={!expanded} defaultScrollPosition="end">
				<MessageScrollArea className="flex-1">
					<MessageScrollViewport data-log="events" aria-label="Events">
						<MessageScrollContent className="cursor-auto gap-0 py-1.5 font-mono text-xs select-text">
							{shown.length ? (
								shown.map((e) => (
									<MessageScrollerItem key={eventKey(e)} className="[contain-intrinsic-size:auto_1.5rem]">
										<Collapsible open={open === eventKey(e)} onOpenChange={(now) => setOpen(now ? eventKey(e) : undefined)}>
											<CollapsibleTrigger data-action-row className="flex w-full items-center gap-3 px-4 py-0.5 text-start whitespace-nowrap data-panel-open:bg-accent">
												<span className="flex-none text-muted-foreground">{new Date(e.ts).toLocaleTimeString("sv-SE")}</span>
												<Badge variant={e.trust === "owner" ? "default" : "secondary"} className="w-14">{e.trust === "owner" ? "owner" : "other"}</Badge>
												<span className="truncate font-semibold" title={e.topic}>{e.topic}</span>
												<span className="flex-1 truncate text-muted-foreground">{short(JSON.stringify(e.payload ?? null), 220)}</span>
											</CollapsibleTrigger>
											<CollapsibleContent className="min-w-0 px-4 pb-1.5 @lg/events:pl-20">
												<Printed sm text={`#${e.id} · ${e.topic} · from ${e.source}\n${JSON.stringify(e.payload ?? null, null, 2)}`} />
											</CollapsibleContent>
										</Collapsible>
									</MessageScrollerItem>
								))
							) : (
								// Nothing to list: the skeleton at the top, an empty state over the whole log.
								<MessageScrollerItem className={cn(!(tab.logLoading && !tab.log.length) && "flex flex-1 flex-col")}>
									{tab.logLoading && !tab.log.length ? (
										<EventLines skeleton />
									) : tab.logError && !tab.log.length ? (
										<Empty><EmptyHeader><EmptyMedia variant="icon"><CircleAlertIcon /></EmptyMedia><EmptyTitle>Could not load the events</EmptyTitle><EmptyDescription>{tab.logError}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="xs" onClick={() => void store.fillEvents(tab)}>Try again</Button></EmptyContent></Empty>
									) : (
										<Empty><EmptyHeader><EmptyMedia variant="icon"><AudioLinesIcon /></EmptyMedia><EmptyTitle>{source.length ? "No events match the filter" : "No events yet"}</EmptyTitle><EmptyDescription>Messages, tool calls, sources, schedules and approvals all appear here.</EmptyDescription></EmptyHeader></Empty>
									)}
								</MessageScrollerItem>
							)}
						</MessageScrollContent>
					</MessageScrollViewport>
					<MessageScrollerButton />
				</MessageScrollArea>
			</MessageScrollerProvider>
		</div>
	);
}

/** The log's lines while its first fetch is out: rows of a line's shape (time, badge, topic, payload). */
export function EventLines(_: { skeleton: true }) {
	const widths = ["w-2/5", "w-3/5", "w-1/3", "w-1/2", "w-2/3", "w-1/4", "w-1/2", "w-3/5"];
	return (
		<div aria-busy="true" aria-label="Loading the events">
			{widths.map((w, i) => (
				<div key={i} className="flex items-center gap-3 px-4 py-1">
					<Skeleton className="h-3 w-14 flex-none" />
					<Skeleton className="h-4 w-14 flex-none rounded-full" />
					<Skeleton className="h-3 w-28 flex-none" />
					<Skeleton className={cn("h-3", w)} />
				</div>
			))}
		</div>
	);
}
