// One tab's conversation: what was said, the work of each turn folded into a line, and what
// waits for the owner. Each kind of line is a small component; the list only draws what changed.
// The parts are shadcn's chat components, composed the way its AI Elements pages show: the thread
// is Message Scroller, a turn is Message (and Bubble for the owner's), the work of a turn is Trace
// (Task, Tool, Reasoning, Subagent and Plan), a request is an Item (Confirmation), a note is a Marker.
import { EllipsisIcon, SmilePlusIcon, ArrowUpRightIcon, BrainIcon, CheckCheckIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CircleCheckIcon, CircleDotIcon, CircleIcon, ClockIcon, CpuIcon, FoldVerticalIcon, GitBranchIcon, InfoIcon, ListChecksIcon, type LucideIcon, MoreHorizontalIcon, PencilIcon, PlayIcon, QuoteIcon, ReplyIcon, PinIcon, SearchIcon, SettingsIcon, ShieldCheckIcon, SquareIcon, TargetIcon, TerminalIcon, TriangleAlertIcon, CopyIcon, Undo2Icon, UsersIcon, Volume2Icon, XIcon, ZapIcon } from "lucide-react";
import { ModelIcon } from "@/components/model-icon";
import { type ComponentProps, type CSSProperties, Fragment, memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMediaQuery } from "usehooks-ts";
import { ReadAloudInlineBars } from "@/components/read-aloud-control";
import { Sound } from "@/components/sound";
import { contextMenu, MenuEntries, type MenuEntry } from "@/components/page-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { lightboxActions, onMediaContextMenu } from "./media-menu.ts";
import { EventRow } from "@/components/event-row";
import { formatEvent, formatJoinNotice } from "./event-format.ts";
import { Attachment, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "@/components/ui/attachment";
import { lookOf } from "@/components/agent-face";
import { AgentAvatar } from "@/components/agent-avatar";
import { AgentPicker } from "@/components/agent-picker";
import { ContextUsage } from "@/components/context-usage";
import { ParticipantHovercard, type ParticipantProfile } from "@/components/participant-hovercard";
import { ModelNotice } from "@/components/model-notice";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Bubble, BubbleContent, BubbleReactions } from "@/components/ui/bubble";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChatBackground, useBackgroundKind } from "@/components/chat-background";
import { Printed } from "@/components/printed";
import { DiffBlock } from "@/components/diff-block";
import { dedentDiffHunks } from "@/lib/diff-lines";
import { safeToolFilePath } from "./markdown-clean.ts";
import { TurnArtifactsList } from "./ArtifactsView.tsx";
import { approvalHeadline, approvalLine, approvalWhole } from "./approval-view.ts";
import { ComposerDock } from "./ComposerDock.tsx";
import { ComposerDockShell } from "@/components/composer-dock-shell";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { AnsweredQuestions, AskedInFull, AskedLines, ComposerCardSlot, QuestionCardHost, questionNumbers, QuestionTrace } from "@/components/question-card";
import { parseQuestionAnswer } from "./questions.ts";
import { WorktreeNudgeBar } from "@/components/worktree-nudge";
import { PushPrimerBar } from "@/components/push-primer";
import { VoiceModelPrimerBar } from "@/components/voice-model-primer";
import { WakeWordPrimerBar } from "@/components/wake-word-primer";
import { ComputerUseBar } from "@/components/computer-use-bar";
import { ComputerPreviewSlot } from "@/components/computer-preview";
import { Kbd } from "@/components/ui/kbd";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { ChatScrollArea, ChatScrollButton, ChatScrollContent, ChatScrollItem, ChatScrollProvider, ChatScrollViewport, useChatScroll } from "@/components/chat-scroll";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { HoverTooltip } from "@/components/hover-tooltip";
import { SwirlMarker } from "@/components/swirl-marker";
import { ConversationChip } from "@/components/conversation-chip";
import { DesignChip, designTouchChipProps, sentDesignChipProps } from "@/components/design-chip";
import { DesignPreviewSlot, isDesignFrameTouch, selectLatestDesignPreview } from "@/components/design-preview";
import { MemoryUpdateCard } from "@/components/memory-update-card";
import { QuoteChip } from "@/components/quote-chip";
import { ConversationShareControl } from "@/components/share-popover";
import { StepsCapsule } from "@/components/steps-capsule";
import { shouldShowStickyUserTurn, type StickyUserStatus, StickyUserTurn } from "@/components/sticky-user-turn";
import { SelectionToolbar, SelectionToolbarButton, useTextSelection } from "@/components/selection-toolbar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { type AgentDetail, type AskedQuestion, media, peerOf, type Stats, type ToolEditDiff, type TranscriptEntry } from "./api.ts";
import { bridge, type VoiceModelsState, type WakeWordState } from "./bridge.ts";
import { SHOW_IN } from "./FileActions.tsx";
import { Composer, type DropKind, dropFiles, isFileDrag, takeRow } from "./Composer.tsx";
import { carried } from "./sidebar/reorder.ts";
import { WelcomeLetter } from "./WelcomeLetter.tsx";
import { fileIconOf } from "@/components/file-icon";
import { LightboxGalleryProvider, LightboxGroupProvider } from "@/components/image-lightbox";
import { ImageAttachment, ImageLightbox, LinkedText, Markdown, MEDIA, SharedMedia, Video, type Where } from "./markdown.tsx";
import { useTick } from "./use-load.ts";
import { resolveSilentEventGroups, type SilentEventGroup, silentGroupTimeSpan, silentGroupToolSummary } from "./silent-event-groups.ts";
import { runs, type ToolCallsMode, transcriptItems, workShown } from "./work-runs.ts";
import { COMPUTER_USE_TOOL, type DesignTouch, isPick, type Item, mediaKind, type OwnerImage, type Part, PREVIEWS, type QuoteSource, quoteId, type SentDesignChip, type SentQuote, type SentReference, type Steer, store, type Tab, type Tone, useModel, useSignal } from "./model.ts";
import { isBubbleReadGlobally, readAloud, supportsSpeech } from "./read-aloud.ts";
import { anchorOf, canShareText, shareIcon, shareText } from "./share.ts";
import { SetupCard, SetupScript } from "./setup/engine.tsx";
import { ago, answerStatsText, childKind, cleanThought, clock, count, formatCompactionSummary, formatCompactionTokens, oneLine, plural, queuePlace, short, shortcut, speedText, tilde, took } from "./text.ts";
import { isHex, onColor } from "./theme.ts";
import { Pulse, STEPPED_TRACE_TITLE as STEPPED } from "@/components/pulse";
import { isQuotePart, MAX_QUOTE_CHARS, sameSource } from "../../src/quotes.ts";
import { agentName } from "./agent-names.ts";

/** A note's tone is information (a warning, a failure), so it colors the note's icon. */
const NOTE_TONE: Record<string, string | undefined> = { warn: "text-warn", bad: "text-destructive", good: "text-primary", accent: "text-primary" };

/** Multi-line markers anchor their 16px icon optically to line 1 of text-sm (20px -> 2px offset). */
const MARKER_ICON_TOP = "self-start translate-y-0.5";

const TONE_ICON: Record<Tone, LucideIcon> = { muted: InfoIcon, warn: TriangleAlertIcon, bad: TriangleAlertIcon, good: CheckIcon, accent: Undo2Icon };

type RunStatus = "run" | "ok" | "fail" | "done" | "failed" | "cancelled";

// Wrap explanations. Tool calls and settled approvals keep TraceTitle's single-line ellipsis.
const TRACE_SUBJECT = "whitespace-normal wrap-anywhere";

/** What Trace calls the state of a line: running, failed, or nothing to say. */
const traceStatus = (status: RunStatus) => (status === "run" ? "running" : status === "fail" || status === "failed" ? "error" : undefined);

/** The icon of a line that runs: the breathing dot while it does (an agent at work), then how it ended. */
function StatusIcon({ status }: { status: RunStatus }) {
	if (status === "run") return <Pulse />;
	return status === "ok" || status === "done" ? <CheckIcon /> : <XIcon />;
}

/**
 * Thinking, as a line (Reasoning). It is open while the model thinks, showing the end of what it
 * thinks, and folds when it is done; once the owner opened or closed it, that choice stays. Its
 * text is shown as it is, never drawn as markdown: it is the model's own words.
 */
const Thought = memo(function Thought({ text, title, description, live = false }: { text: string; title: string; description?: string; live?: boolean }) {
	const [open, setOpen] = useState<boolean>();
	const clean = cleanThought(text);
	const line = (
		<TraceLine status={live ? "running" : undefined}>
			<TraceIcon>
				<BrainIcon />
			</TraceIcon>
			<TraceTitle className={cn("shrink-0", STEPPED)}>{title}</TraceTitle>
			{description ? <TraceDescription className="min-w-0 shrink truncate text-muted-foreground" title={description}>{description}</TraceDescription> : null}
		</TraceLine>
	);
	if (!clean) return <div data-part="thought">{line}</div>;
	return (
		<TraceCollapsible open={open ?? live} onOpenChange={setOpen} data-part="thought">
			<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
			<TraceCollapsibleContent>
				<ThoughtText text={clean} live={live} />
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
});

/**
 * The whole text of a thought, always: a box that only grows up to its height, so the thread above never
 * moves. While it streams, the box follows the end of the text, unless the owner scrolled up to read: a
 * lightweight O(1) scroller nested in the thread's. It opens where the thought was when it was opened:
 * at the end while the model thinks, at the beginning once it is done.
 */
function ThoughtText({ text, live }: { text: string; live: boolean }) {
	const [from] = useState<"start" | "end">(live ? "end" : "start");
	return (
		<ChatScrollProvider autoScroll={live} defaultScrollPosition={from}>
			<ChatScrollArea>
				<ChatScrollViewport aria-label="Thinking" data-part="thought-text" className="max-h-80">
					<ChatScrollContent className="gap-0 pe-8">
						<ChatScrollItem className="wrap-anywhere whitespace-pre-wrap select-text">{text}</ChatScrollItem>
					</ChatScrollContent>
				</ChatScrollViewport>
				<ChatScrollButton size="icon-xs" className="start-auto end-1 translate-x-0 rtl:translate-x-0" />
			</ChatScrollArea>
		</ChatScrollProvider>
	);
}

const LIVE_EDIT_PREVIEW_LINES = 5;
const EXPANDED_EDIT_PREVIEW_LINES = 16;
const MAX_AUTO_OPEN_EDITS = 2;

/** Compact inline diff preview rendered inside an `edit` / `write` tool call row. */
function ToolDiffPreview({ diff, compact, onOpenFile }: { diff: ToolEditDiff; compact: boolean; onOpenFile?: () => void }) {
	const [expanded, setExpanded] = useState(false);
	const allLines = useMemo(() => dedentDiffHunks(diff.diff).split("\n"), [diff.diff]);
	const limit = compact ? LIVE_EDIT_PREVIEW_LINES : EXPANDED_EDIT_PREVIEW_LINES;
	const collapsible = allLines.length > limit;
	const hiddenCount = Math.max(0, diff.totalLines - (expanded ? allLines.length : Math.min(allLines.length, limit)));
	const shownDiff = collapsible && !expanded ? allLines.slice(0, limit).join("\n") : allLines.join("\n");

	const footer =
		collapsible || diff.truncated || onOpenFile ? (
			<>
				{collapsible ? (
					<Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setExpanded((v) => !v)}>
						{expanded ? (
							<>
								<ChevronUpIcon data-icon="inline-start" />
								Show less
							</>
						) : (
							<>
								<ChevronDownIcon data-icon="inline-start" />
								+{hiddenCount} more {hiddenCount === 1 ? "line" : "lines"}
							</>
						)}
					</Button>
				) : diff.truncated ? (
					<span className="text-xs text-muted-foreground">+{hiddenCount} more lines</span>
				) : (
					<span />
				)}
				{onOpenFile ? (
					<Button variant="ghost" size="xs" className="ms-auto text-muted-foreground" onClick={onOpenFile}>
						Open in Code
						<ArrowUpRightIcon data-icon="inline-end" />
					</Button>
				) : null}
			</>
		) : undefined;

	return <DiffBlock data-tool-edit-diff="" size="sm" hideActions truncateLines text={shownDiff} footer={footer} />;
}

/** One tool call (Tool): a line with what it did, which opens on what it returned or why it failed. */
const Call = memo(function Call({ tool, subject, status, ms, depth = 0, output, error, images, diff, autoPreview = false, onOpenFile, peer }: { tool: string; subject?: string; status: "run" | "ok" | "fail"; ms?: number; depth?: number; output?: string; error?: string; images?: string[]; diff?: ToolEditDiff; autoPreview?: boolean; onOpenFile?: () => void; peer?: string }) {
	const [manualOpen, setManualOpen] = useState<boolean | undefined>(undefined);
	const hasDiff = Boolean(diff && !error);
	const more = Boolean(hasDiff || output || error || images?.length);
	// A call made inside another one is drawn under it, by how deep it is.
	const root = { "data-part": "tool", style: depth ? { paddingLeft: `calc(var(--spacing) * ${depth * 3.5})` } : undefined };
	const line = (
		<TraceLine status={traceStatus(status)} {...(more ? {} : root)}>
			<TraceIcon>
				<StatusIcon status={status} />
			</TraceIcon>
			{/* Font family only: a tool's name and its subject are code. */}
			<TraceTitle className={cn("font-mono", STEPPED)} title={subject ? `${tool} ${subject}` : tool}>
				<span data-tool>{tool}</span>
				{subject ? ` ${subject}` : null}
			</TraceTitle>
			{hasDiff && diff ? (
				<span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
					{diff.added > 0 ? <span className="text-add">+{diff.added}</span> : null}
					{diff.removed > 0 ? <span className="text-del">−{diff.removed}</span> : null}
				</span>
			) : null}
			{ms !== undefined ? <TraceDescription className="whitespace-nowrap text-muted-foreground">{took(ms)}</TraceDescription> : null}
		</TraceLine>
	);
	// A line until there is something to open (Trace's rule).
	if (!more) return line;
	const isOpen = manualOpen ?? (hasDiff && autoPreview);
	return (
		<TraceCollapsible {...root} open={isOpen} onOpenChange={(next) => setManualOpen(next)}>
			<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
			<TraceCollapsibleContent className="flex flex-col gap-2">
				{hasDiff && diff ? (
					<ToolDiffPreview diff={diff} compact={autoPreview && manualOpen === undefined} onOpenFile={onOpenFile} />
				) : output || error ? (
					<Printed sm text={(error ?? output)!} failed={Boolean(error)} />
				) : null}
				{(images ?? []).map((id) => (
					<div className={MEDIA.box.image} key={id}>
						<ImageLightbox src={media.tool(id, peer)} ariaLabel="Enlarge the picture" />
					</div>
				))}
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
});

/**
 * A sub-task (Subagent): who does it and what, as a line that opens its own tab. Its own calls
 * are not in this conversation's stream, so they are read in that tab and only counted here.
 */
function Child({ part, peer }: { part: Extract<Part, { p: "child" }>; peer?: string }) {
	const running = part.status === "run";
	useTick(1000, running && Boolean(part.startedAt));
	const title = `↳ ${agentName(part.agent)} · ${childKind(part.kind)} #${part.task}${part.label ? `: ${part.label}` : ""}`;
	const spec = [part.model, part.thinking ? `reasoning ${part.thinking}` : ""].filter(Boolean).join(" · ");
	const tip = [title, spec].filter(Boolean).join("\n");
	const meta = running
		? [
				"running",
				part.startedAt ? clock(Math.max(0, Math.round((Date.now() - part.startedAt) / 1000))) : "",
				part.tools ? plural(part.tools, "tool call") : "",
				part.failed ? `${part.failed} failed` : "",
			]
				.filter(Boolean)
				.join(" · ")
		: (part.how ?? "");
	const line = (
		<TraceLine status={traceStatus(part.status)}>
			<TraceIcon>
				<StatusIcon status={part.status} />
			</TraceIcon>
			<TraceTitle className={STEPPED} title={tip}>
				{title}
				{peer ? null : <span className="sr-only"> (opens in a new tab)</span>}
			</TraceTitle>
			{meta ? <TraceDescription className="whitespace-nowrap text-muted-foreground">{meta}</TraceDescription> : null}
			{peer ? null : (
				<TraceIcon>
					<ArrowUpRightIcon />
				</TraceIcon>
			)}
		</TraceLine>
	);
	if (peer) {
		return (
			<div data-part="child" className="min-h-6 items-center" style={part.depth > 1 ? { paddingLeft: `calc(var(--spacing) * ${(part.depth - 1) * 3.5})` } : undefined}>
				{line}
			</div>
		);
	}
	return (
		<button type="button" data-part="child" data-action-row className="min-h-6 items-center rounded-md outline-none" style={part.depth > 1 ? { paddingLeft: `calc(var(--spacing) * ${(part.depth - 1) * 3.5})` } : undefined} onClick={() => void store.openTask(part.task, true)}>
			{line}
		</button>
	);
}

function PartLine({ part, live, where, rootDir, autoPreview }: { part: Part; live: boolean; where?: Where; rootDir?: string; autoPreview?: boolean }) {
	if (part.p === "thought") {
		const running = live && !part.done;
		const time = running ? `${Math.round((Date.now() - part.startedAt) / 1000)}s` : part.done ? took(part.ms) : "";
		return <Thought text={part.text} live={running} title={running ? "Thinking" : "Thought"} description={[time, part.speed].filter(Boolean).join(" · ")} />;
	}
	if (part.p === "words")
		return (
			<div className="min-w-0 select-text" data-part="words">
				<Markdown text={part.text} where={where} />
			</div>
		);
	const peer = peerOf(where?.agent);
	if (part.p === "child") return <Child part={part} peer={peer} />;
	const openable = !peer && where?.localFiles && where.agent && where.session && part.subject ? safeToolFilePath(part.subject, rootDir) : undefined;
	return (
		<Call
			tool={part.tool}
			subject={part.subject}
			status={part.status}
			ms={part.ms}
			depth={part.depth}
			output={part.status === "fail" ? undefined : part.output}
			error={part.status === "fail" ? (part.output ?? part.preview) : undefined}
			images={part.images}
			diff={part.diff}
			autoPreview={autoPreview}
			onOpenFile={openable && where?.agent ? () => store.openCodeFile(where.agent, where.session, openable) : undefined}
			peer={peer}
		/>
	);
}

/** "12 tool calls · bash ×6 · read ×4 · edit · +1 more · 2 thoughts · 1 failed" */
function workHead(parts: Part[], done: boolean): string {
	const tools = parts.filter((p) => p.p === "tool") as Array<Extract<Part, { p: "tool" }>>;
	const by = new Map<string, number>();
	for (const t of tools) by.set(t.tool, (by.get(t.tool) ?? 0) + 1);
	const top = [...by].sort((a, b) => b[1] - a[1]);
	const thoughts = parts.filter((p) => p.p === "thought").length;
	const subs = parts.filter((p) => p.p === "child").length;
	const failed = tools.filter((t) => t.status === "fail").length;
	return [
		tools.length ? `${plural(tools.length, "tool call")}${done ? "" : " so far"}` : "",
		...top.slice(0, 3).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)),
		top.length > 3 ? `+${top.length - 3} more` : "",
		subs ? plural(subs, "sub-task") : "",
		thoughts ? plural(thoughts, "thought") : "",
		failed ? `${failed} failed` : "",
	]
		.filter(Boolean)
		.join(" · ");
}

type WorkItem = Extract<Item, { t: "work" }>;

/** Keep spoken updates between the groups of calls they describe. Compact and nested silent runs keep one disclosure. */
function Work({ item, tab, where: explicitWhere, single }: { item: WorkItem; tab?: Tab; where?: Where; single?: boolean }) {
	const mode = useSyncExternalStore(store.subscribe, () => store.toolCalls);
	const rootDir = tab?.kind === "chat" ? (tab.worktree?.path ?? tab.folder ?? tab.workspace ?? store.agent(tab.agent)?.workspace) : undefined;
	const where: Where = explicitWhere ?? {
		agent: tab?.agent ?? "",
		session: tab?.kind === "chat" ? tab.session : tab?.kind === "peer-chat" ? tab.viewSession : undefined,
		folder: tab?.kind === "chat" ? tab.viewFolder : undefined,
		localFiles: tab?.kind === "chat" ? true : undefined,
	};
	if (single || mode === "compact" || !item.parts.some((part) => part.p === "words" && part.text.trim()))
		return <WorkGroup item={item} parts={item.parts} done={item.done} mode={mode} where={where} rootDir={rootDir} />;
	const groups = runs(item.parts, 0);
	return (
		<div className="flex min-w-0 flex-col gap-3.5">
			{groups.map((run, i) =>
				run.words ? (
					<Message key={run.key}>
						<MessageContent>
							<PartLine part={run.words} live={false} where={where} rootDir={rootDir} />
						</MessageContent>
					</Message>
				) : (
					<WorkGroup
						key={run.key}
						item={item}
						group={run.key}
						parts={run.steps.map((step) => step.part)}
						done={item.done || i < groups.length - 1}
						mode={mode}
						where={where}
						rootDir={rootDir}
					/>
				),
			)}
		</div>
	);
}

/** Each group folds independently. Only the last one can still be receiving steps. */
function WorkGroup({ item, parts, done, mode, where, rootDir, group }: { item: WorkItem; parts: Part[]; done: boolean; mode: ToolCallsMode; where: Where; rootDir?: string; group?: string }) {
	// The initial group inherits a manual choice made before the first update arrived.
	const manual = group === undefined ? item.open : item.openGroups?.[group] ?? (group === "s-1" ? item.open : undefined);
	const [, redraw] = useState(0);
	const { open, shown } = workShown({ parts, done, open: manual }, mode);
	const toggle = () => {
		if (group !== undefined) (item.openGroups ??= {})[group] = !open;
		else item.open = !open;
		redraw((v) => v + 1);
	};
	// A turn or group with a single call or thought is that call or thought itself, with no line above it.
	if (parts.length === 1 && done)
		return (
			<Trace data-item="work">
				<PartLine part={parts[0]} live={false} where={where} rootDir={rootDir} />
			</Trace>
		);
	const head = workHead(parts, done) || "working";
	// Only the entire block has a measured duration, not its individual groups.
	const description = done ? (group === undefined && item.ms !== undefined ? took(item.ms) : "") : !open && parts.length > shown.length ? "show all" : "";
	// While a turn runs, temporarily show compact diffs under the latest 2 non-instruction edit/write calls.
	const autoPreviewAt = new Set<number>();
	if (!done) {
		const offset = parts.length - shown.length;
		for (let i = shown.length - 1; i >= 0 && autoPreviewAt.size < MAX_AUTO_OPEN_EDITS; i--) {
			const p = shown[i];
			if (p.p === "tool" && p.status === "ok" && p.diff && !p.diff.instruction) autoPreviewAt.add(offset + i);
		}
	}
	// While the turn runs its last lines show under the head; a click shows all of them, another folds it.
	return (
		<TraceCollapsible open={shown.length > 0} onOpenChange={toggle} data-item="work" data-open={open || undefined} data-tools={parts.filter((p) => p.p === "tool").length}>
			<TraceCollapsibleTrigger>
				<TraceLine status={done ? undefined : "running"}>
					<TraceIcon>{done ? <ListChecksIcon /> : <Pulse />}</TraceIcon>
					<TraceTitle className={STEPPED} title={head}>{head}</TraceTitle>
					{description ? <TraceDescription className="text-muted-foreground">{description}</TraceDescription> : null}
				</TraceLine>
			</TraceCollapsibleTrigger>
			<TraceCollapsibleContent className="flex flex-col gap-2">
				{/* One Trace per run of steps: what the agent said on the way ends a run (Trace's rule). */}
				{runs(parts, parts.length - shown.length).map((run) =>
					run.words ? (
						<PartLine key={run.key} part={run.words} live={!done} where={where} rootDir={rootDir} />
					) : (
						<Trace key={run.key}>
							{run.steps.map(({ part, at }) => (
								<PartLine key={at} part={part} live={!done} where={where} rootDir={rootDir} autoPreview={autoPreviewAt.has(at)} />
							))}
						</Trace>
					),
				)}
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
}

const tickClock = (ms: number | undefined): string => {
	if (!ms) return "";
	const d = new Date(ms);
	return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("sv-SE");
};

/** Consecutive identical silent (NO_REPLY) event runs folded into one collapsible Trace line. */
function SilentEventGroupRow({ group, tab }: { group: SilentEventGroup; tab: Tab }) {
	const [open, setOpen] = useState(false);
	const formatted = useMemo(() => formatEvent(group.label, group.body), [group.label, group.body]);
	const toolSummary = silentGroupToolSummary(group.runs);
	const span = group.running ? "" : silentGroupTimeSpan(group.runs);
	const detail = toolSummary || formatted.summary;
	const countText = `${plural(group.runs.length, "run")}${group.running ? " so far" : ""}`;
	const headline = [countText, formatted.title, detail].filter(Boolean).join(" · ");
	const where: Where = {
		agent: tab.agent,
		session: tab.kind === "chat" ? tab.session : tab.kind === "peer-chat" ? tab.viewSession : undefined,
		localFiles: tab.kind === "chat" ? true : undefined,
	};

	const activeRun = group.running ? group.runs.at(-1) : undefined;
	const activeParts = activeRun?.work?.parts ?? [];
	const showLivePreview = !open && group.running && activeParts.length > 0;
	const expanded = open || showLivePreview;

	return (
		<Trace data-item="event-group" data-count={group.runs.length} className="select-text">
			<TraceCollapsible open={expanded} onOpenChange={() => setOpen((was) => !was)}>
				<TraceCollapsibleTrigger>
					<TraceLine status={group.running ? "running" : undefined}>
						<TraceIcon>{group.running ? <Pulse /> : <ZapIcon />}</TraceIcon>
						<TraceTitle className={STEPPED} title={headline}>
							{countText}
							{" · "}
							<span className="font-medium text-foreground">{formatted.title}</span>
							{detail ? <> · {detail}</> : null}
						</TraceTitle>
						{showLivePreview ? (
							<TraceDescription className="hidden whitespace-nowrap sm:inline">show all</TraceDescription>
						) : span ? (
							<TraceDescription className="hidden whitespace-nowrap sm:inline">{span}</TraceDescription>
						) : null}
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent className="flex flex-col gap-2">
					{open ? (
						<>
							{formatted.raw ? (
								<div className="rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground">
									{short(formatted.raw, 400)}
								</div>
							) : null}
							<Trace className="gap-1.5">
								{group.runs.map((run) => {
									const time = tickClock(run.event.at);
									const parts = run.work?.parts ?? [];
									if (parts.length === 0) {
										return (
											<TraceLine key={run.event.id} status={run.running ? "running" : undefined}>
												<TraceIcon>{run.running ? <Pulse /> : <CheckIcon />}</TraceIcon>
												{time ? <TraceDescription className="text-xs">{time}</TraceDescription> : null}
												<TraceTitle>{run.running ? "checking…" : "no reply"}</TraceTitle>
											</TraceLine>
										);
									}
									if (parts.length === 1 && parts[0].p === "tool") {
										const part = parts[0];
										return (
											<TraceLine key={run.event.id} status={traceStatus(part.status)}>
												<TraceIcon><StatusIcon status={part.status} /></TraceIcon>
												{time ? <TraceDescription className="text-xs">{time}</TraceDescription> : null}
												<TraceTitle className={cn("font-mono", STEPPED)} title={part.subject ? `${part.tool} ${part.subject}` : part.tool}>
													<span data-tool>{part.tool}</span>
													{part.subject ? ` ${part.subject}` : null}
												</TraceTitle>
												{part.ms !== undefined ? <TraceDescription className="whitespace-nowrap text-muted-foreground">{took(part.ms)}</TraceDescription> : null}
											</TraceLine>
										);
									}
									return (
										<div key={run.event.id} className="flex min-w-0 flex-col gap-1">
											{time ? <span className="font-mono text-xs text-muted-foreground/70 tabular-nums">{time}</span> : null}
											{run.work ? <Work item={run.work} tab={tab} single /> : null}
										</div>
									);
								})}
							</Trace>
						</>
					) : (
						<Trace>
							{activeParts.slice(-6).map((part, idx) => (
								<PartLine key={idx} part={part} live where={where} rootDir={tab.kind === "chat" ? (tab.worktree?.path ?? tab.folder ?? tab.workspace ?? store.agent(tab.agent)?.workspace) : undefined} />
							))}
						</Trace>
					)}
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/** A picture in the conversation, clickable to enlarge in a dialog. */
function Picture({ url, name }: { url: string; name: string }) {
	return (
		<div className={MEDIA.box.image}>
			<ImageLightbox src={url} alt={name} draggable={false} />
			{name ? <div className={MEDIA.cap}>{name}</div> : null}
		</div>
	);
}

function FileAttachment({ name, className }: { name: string; className?: string }) {
	const Kind = fileIconOf(name);
	return (
		<Attachment size="xs" className={className}>
			<AttachmentMedia>
				<Kind />
			</AttachmentMedia>
			<AttachmentContent>
				<AttachmentTitle>{name}</AttachmentTitle>
			</AttachmentContent>
		</Attachment>
	);
}

/** The owner's turn (or a task's prompt): a bubble on the owner's side, with the files and pictures it brought. */
function SentReferenceChip({ reference, onOpen }: { reference: SentReference; onOpen?: (ref: SentReference) => void }) {
	useModel(PREVIEWS);
	useModel(store);
	const liveConv = store.conversations.get(reference.agent)?.find((c) => c.session === reference.session);
	return (
		<ConversationChip
			reference={reference}
			title={liveConv ? store.titleOf(reference.agent, reference.session) : reference.title}
			last={liveConv?.last ?? reference.last}
			preview={store.conversationPreview(reference.agent, reference.session)}
			attention={store.previewAttention(reference.agent, reference.session)}
			metadata={store.previewMetadata(reference.agent, reference.session, { hideContextLabel: true })}
			onPreview={() => void store.loadConversationPreview(reference.agent, reference.session)}
			onOpen={onOpen ? () => onOpen(reference) : undefined}
		/>
	);
}

/** Shared attachments/quotes/text renderer reused by `OwnerTurn` and `StickyUserOverlay`. */
function OwnerTurnDetails({
	text,
	tools,
	mark,
	files,
	images,
	references,
	onOpenReference,
	designChips,
	onOpenDesignChip,
	quotes,
	onQuote,
	where,
	compact,
}: {
	text?: string;
	/** Beside the bubble (`MessageTools`). */
	tools?: ReactNode;
	/** On the bubble (`MessageMarks`), when there is one. */
	mark?: ReactNode;
	files?: string[];
	images?: OwnerImage[];
	references?: SentReference[];
	onOpenReference?: (ref: SentReference) => void;
	designChips?: SentDesignChip[];
	onOpenDesignChip?: (chip: SentDesignChip) => void;
	quotes?: SentQuote[];
	onQuote?: (quote: SentQuote) => void;
	where?: Where;
	compact?: boolean;
}) {
	const body = text ?? "";
	const imageSize = compact ? "xs" : undefined;
	const hasRefsOrDesigns = Boolean(references?.length || designChips?.length);
	let pinIdx = 0;
	const quotesNode = quotes?.length ? (
		quotes.some((q) => q.reply?.trim()) ? (
			<div className={cn("flex flex-col gap-3", body.trim() && "mb-3")}>
				{quotes.map((q, i) => (
					<div key={i} data-slot="quote-with-reply" className="flex min-w-0 flex-col items-start gap-1">
						<QuoteChip text={q.text} className="bg-background whitespace-normal" onOpen={onQuote && q.source ? () => onQuote(q) : undefined} />
						{q.reply?.trim() ? (
							<div data-slot="quote-reply-text" className="flex min-w-0 gap-1.5 self-stretch border-l-2 border-border pl-2">
								<ReplyIcon className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
								<span className="min-w-0 break-words">
									<LinkedText text={q.reply.trim()} where={where} />
								</span>
							</div>
						) : null}
					</div>
				))}
			</div>
		) : (
			<div className={cn("flex flex-wrap gap-1.5 whitespace-normal", body.trim() && "mb-2")}>
				{quotes.map((q, i) => (
					<QuoteChip key={i} text={q.text} className="bg-background" onOpen={onQuote && q.source ? () => onQuote(q) : undefined} />
				))}
			</div>
		)
	) : null;

	const imageItems = (images ?? []).filter((img) => {
		const k = mediaKind(img.url.split(/[?#]/)[0]) ?? mediaKind(img.name);
		return k !== "video" && k !== "audio";
	});
	const inlineMedia = (images ?? []).filter((img) => {
		const k = mediaKind(img.url.split(/[?#]/)[0]) ?? mediaKind(img.name);
		return k === "video" || k === "audio";
	});

	return (
		<>
			{imageItems.length === 1 && !compact ? (
				<ImageAttachment src={imageItems[0].url} alt={imageItems[0].name} />
			) : imageItems.length ? (
				<AttachmentGroup className="max-w-full">
					{imageItems.map((img, i) => (
						<ImageAttachment key={`${img.url}:${i}`} src={img.url} alt={img.name} size={imageSize} />
					))}
				</AttachmentGroup>
			) : null}
			{inlineMedia.length > 0 && !compact ? (
				<div className="flex flex-wrap justify-end gap-2">
					{inlineMedia.map((m, i) => (
						<SharedMedia key={`${m.url}:${i}`} src={m.url} alt={m.name} />
					))}
				</div>
			) : inlineMedia.length > 0 ? (
				<AttachmentGroup className="max-w-full" tabIndex={0} role="group" aria-label="Attached media">
					{inlineMedia.map((m, i) => (
						<FileAttachment key={`${m.url}:${i}`} name={m.name} />
					))}
				</AttachmentGroup>
			) : null}
			{files?.length === 1 && !compact ? (
				<FileAttachment name={files[0]} />
			) : files?.length ? (
				<AttachmentGroup className="max-w-full" tabIndex={0} role="group" aria-label="Attached files">
					{files.map((f) => (
						<FileAttachment key={f} name={f} />
					))}
				</AttachmentGroup>
			) : null}
			{hasRefsOrDesigns ? (
				<AttachmentGroup
					className={cn("max-w-full snap-none focus-within:mask-none", !compact && "justify-end-safe")}
					role="group"
					aria-label="Referenced conversations and designs"
					onFocus={(event) => event.target.closest("[data-slot=conversation-chip],[data-slot=design-chip]")?.scrollIntoView({ block: "nearest", inline: "nearest" })}
				>
					{references?.map((ref) => (
						<SentReferenceChip key={`${ref.agent}:${ref.session}`} reference={ref} onOpen={onOpenReference} />
					))}
					{designChips?.map((chip, i) => {
						const index = chip.kind === "pin" ? pinIdx++ : undefined;
						return (
							<DesignChip
								key={`${chip.kind}:${chip.scope ?? ""}:${chip.workspace ?? ""}:${chip.file}:${chip.pinId ?? i}`}
								agent={where?.agent ?? ""}
								session={where?.session}
								{...sentDesignChipProps(chip, { index })}
								onOpen={onOpenDesignChip ? () => onOpenDesignChip(chip) : undefined}
							/>
						);
					})}
				</AttachmentGroup>
			) : null}
			{body.trim() || quotesNode ? (
				compact ? (
					<div className="min-w-0 wrap-break-word whitespace-pre-wrap select-text [&_a]:wrap-anywhere">
						{quotesNode}
						{body.trim() ? <LinkedText text={body} where={where} /> : null}
					</div>
				) : (
					<div className="flex w-full min-w-0 justify-end gap-1">
						{tools}
						<OwnerBubble agent={where?.agent} className="has-data-[slot=bubble-reactions]:mb-3">
							<BubbleContent className={cn("whitespace-pre-wrap select-text", ON_PRIMARY)}>
								{quotesNode}
								<LinkedText text={body} where={where} />
							</BubbleContent>
							{mark}
						</OwnerBubble>
					</div>
				)
			) : null}
		</>
	);
}

/** The brand color for the owner's messages: that of the agent they talk to where it has one, and else the theme's own. It follows a change of that color. */
function useAgentPrimary(agent: string | undefined): CSSProperties | undefined {
	const color = useSyncExternalStore(store.subscribe, () => (agent ? store.agent(agent)?.color : undefined));
	return isHex(color) ? ({ "--primary": color, "--primary-foreground": onColor(color) } as CSSProperties) : undefined;
}

function OwnerBubble({ agent, ...props }: { agent?: string } & ComponentProps<typeof Bubble>) {
	return <Bubble align="end" style={useAgentPrimary(agent)} {...props} />;
}

/** The owner's bubble: all that is in it keeps to the color it is filled with (`.on-primary`, index.css). */
export const ON_PRIMARY = "on-primary rounded-2xl px-3.5";

/** Whether every message shows its date and time (`ui.messageTimes`). A row is drawn again only when its message changes, so what shows it listens for itself. */
const useMessageTimes = (): boolean => useSyncExternalStore(store.subscribe, () => store.messageTimes);

/** When a message was sent or an answer arrived: the date and the time where the owner wants them on every message, else how long ago. */
function When({ at }: { at: number }) {
	const full = useMessageTimes();
	// How long ago, said again each minute: "just now" must not stay so (shares one timer across all messages).
	useTick(60_000, !full);
	return <time data-slot="message-time" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()} className="font-normal tabular-nums">{full ? new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : ago(at)}</time>;
}

/** The line under a message with its date and time, where the owner wants it on every message. */
function MessageTime({ at, className }: { at?: number; className?: string }) {
	return useMessageTimes() && at ? <MessageFooter className={className}><When at={at} /></MessageFooter> : null;
}

/** Under an answer whose actions sit beside the bubble: the time, where the owner wants it, and the stats of that answer. The last settled answer keeps its stats in view; the others show them with the pointer or the focus. */
function AnswerMeta({ at, stats, lastAnswer }: { at?: number; stats?: Stats; lastAnswer?: boolean }) {
	const shown = useMessageTimes();
	const statsLine = answerStatsText(stats);
	const time = shown && at ? <When at={at} /> : null;
	if (!time && !statsLine) return null;
	return (
		<MessageFooter className="gap-1.5 px-0 font-normal tabular-nums">
			{time}
			{statsLine ? (
				<span className={cn("flex min-w-0 items-center gap-1.5", !lastAnswer && "opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100")}>
					{time ? <span aria-hidden="true" className="shrink-0">·</span> : null}
					<span data-part="stats" className="min-w-0 truncate" title={statsLine}>{statsLine}</span>
				</span>
			) : null}
		</MessageFooter>
	);
}

/** A message of the owner's. With `menu`, a right click on it offers to branch from it. */
export function OwnerTurn({ at, text, tools, mark, from, files, images, references, onOpenReference, designChips, onOpenDesignChip, menu, skeleton, footer, actions, quotes, onQuote, quoteTask, where }: { /** When it was sent: under the bubble, where the owner wants it on every message. */ at?: number; text?: string; /** Beside the bubble (`MessageTools`). */ tools?: ReactNode; /** On the bubble (`MessageMarks`). */ mark?: ReactNode; from?: string; files?: string[]; images?: OwnerImage[]; references?: SentReference[]; onOpenReference?: (ref: SentReference) => void; designChips?: SentDesignChip[]; onOpenDesignChip?: (chip: SentDesignChip) => void; menu?: () => void; quotes?: SentQuote[]; onQuote?: (quote: SentQuote) => void; quoteTask?: number; where?: Where; /** While the conversation loads: a bubble's shape on the owner's side, from stock Skeleton. */ skeleton?: boolean; /** A line under the bubble (whether running work read it). */ footer?: ReactNode; /** What can be done with the message (`OwnerActions`): shown while the pointer or the focus is on it, and always on a touch screen. */ actions?: ReactNode }) {
	const time = useMessageTimes() && at ? <When at={at} /> : null;
	if (skeleton)
		return (
			<Message align="end" data-item="user-skeleton">
				<MessageContent>
					<Skeleton className="h-9 w-56 rounded-2xl" />
				</MessageContent>
			</Message>
		);
	return (
		<Message align="end" data-item="user" data-from={from} data-quote-task={quoteTask} data-quote-part={quoteTask === undefined ? undefined : "prompt"} onContextMenu={menu ? (e) => (e.preventDefault(), menu()) : undefined}>
			<MessageContent>
				{from ? <MessageHeader>{from}</MessageHeader> : null}
				<OwnerTurnDetails text={text} tools={tools} mark={mark} files={files} images={images} references={references} onOpenReference={onOpenReference} designChips={designChips} onOpenDesignChip={onOpenDesignChip} quotes={quotes} onQuote={onQuote} where={where} />
				{footer || time ? <MessageFooter className="gap-2">{footer}{time}</MessageFooter> : null}
				{actions ? (
					<MessageFooter data-part="actions" className="gap-2 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-data-[audio=playing]:opacity-100 [@media(hover:none)]:opacity-100">
						{actions}
					</MessageFooter>
				) : null}
			</MessageContent>
		</Message>
	);
}

// If a hint flips up, clear the message, not just the action at its foot.
function messageTipOffset(action: RefObject<HTMLElement | null>) {
	return ({ side }: { side: string }) => {
		const el = action.current;
		const message = el?.closest('[data-slot="message"]');
		return side === "top" && el && message ? el.getBoundingClientRect().top - message.getBoundingClientRect().top + 4 : 4;
	};
}

/** Copy a message to the clipboard, holding "Copied" for two seconds as stock's copy button does. */
function CopyMessageButton({ text }: { text: string }) {
	const button = useRef<HTMLButtonElement>(null);
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const t = setTimeout(() => setCopied(false), 2000);
		return () => clearTimeout(t);
	}, [copied]);
	return (
		<HoverTooltip>
			<TooltipTrigger render={<Button ref={button} variant="ghost" size="icon-xs" data-action="copy" data-state={copied ? "copied" : undefined} aria-label={copied ? "Copied" : "Copy the message"} onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => store.flash("Could not copy the message.", "warn"))} />}>
				{copied ? <CheckIcon /> : <CopyIcon />}
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={messageTipOffset(button)}>{copied ? "Copied" : "Copy"}</TooltipContent>
		</HoverTooltip>
	);
}

/** Share a message through the device's native share sheet (hidden where no OS share sheet exists). */
function ShareMessageButton({ text }: { text: string }) {
	const button = useRef<HTMLButtonElement>(null);
	if (!canShareText()) return null;
	const ShareGlyph = shareIcon();
	return (
		<HoverTooltip>
			<TooltipTrigger render={<Button ref={button} variant="ghost" size="icon-xs" data-action="share" aria-label="Share the message" onClick={() => void shareText(text, { anchor: anchorOf(button.current) })} />}>
				<ShareGlyph />
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={messageTipOffset(button)}>Share</TooltipContent>
		</HoverTooltip>
	);
}

/**
 * Attach quoted text (from a selection or a whole answer) to the conversation's composer,
 * focusing either the main composer or the quote's own reply box (`reply`).
 */
function addQuote(tab: Tab, raw: string, source: QuoteSource | undefined, reply: boolean): void {
	const trimmed = raw.trim();
	if (!trimmed) return;
	const text = trimmed.length > MAX_QUOTE_CHARS ? `${trimmed.slice(0, MAX_QUOTE_CHARS - 1).trimEnd()}…` : trimmed;
	let it = tab.quotes.find((q) => q.text === text && sameSource(q.source, source));
	if (!it) tab.quotes.push((it = { id: quoteId(), text, tab: tab.key, ...(source ? { source } : {}) }));
	if (reply) tab.replying = it.id;
	tab.touchDraft();
	store.ask_(reply ? "focus-reply" : "focus-input");
}

/** One-shot Read Aloud trigger inside a message bubble's action row. */
function SpeakMessageButton({ tab, bubbleId, text, task }: { tab: Tab; bubbleId: string; text: string; task?: number }) {
	const button = useRef<HTMLButtonElement>(null);
	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	if (!supportsSpeech(store.platform)) return null;
	const speaking = snap.speakingSource === "bubble" && snap.speakingBubbleId === bubbleId;
	const readingGlobally = !speaking && isBubbleReadGlobally(snap, tab, { task, text });
	const label = speaking ? "Stop reading" : readingGlobally ? "Already reading aloud" : "Read aloud";
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						ref={button}
						variant={speaking ? "secondary" : "ghost"}
						size="icon-xs"
						className={cn(speaking && "group/audio")}
						data-action="speak"
						data-audio={speaking ? "playing" : undefined}
						aria-pressed={speaking}
						aria-disabled={readingGlobally || undefined}
						aria-label={label}
						onClick={() => {
							if (!readingGlobally) readAloud.toggleBubble(tab, bubbleId, text);
						}}
					/>
				}
			>
				{speaking ? <ReadAloudInlineBars loading={snap.speakingPhase === "loading"} /> : <Volume2Icon />}
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={messageTipOffset(button)}>
				{label}
			</TooltipContent>
		</HoverTooltip>
	);
}

/** The reactions offered: agree, disagree, thanks, funny, done, thinking, looking, celebrate. */
const REACTIONS = ["👍", "👎", "❤️", "😂", "✅", "🤔", "👀", "🎉"];

/** The reaction to a message. A row is drawn again only when its message changes, so what shows it listens for itself. */
const useReaction = (tab: Tab, task: number, part: "prompt" | "answer"): string | undefined => useSyncExternalStore(tab.subscribe, () => store.reactionTo(tab, task, part));

/** Picks a reaction to a message. The one that is on is marked, and picking it again takes it off. */
function ReactButton({ tab, task, part }: { tab: Tab; task: number; part: "prompt" | "answer" }) {
	const [open, setOpen] = useState(false);
	const on = useReaction(tab, task, part);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<HoverTooltip>
				<TooltipTrigger render={<PopoverTrigger render={<Button variant="ghost" size="icon-sm" data-action="react" aria-label="React to the message" />} />}><SmilePlusIcon /></TooltipTrigger>
				<TooltipContent>React</TooltipContent>
			</HoverTooltip>
			<PopoverContent side="top" className="w-auto flex-row gap-0.5 p-1" role="group" aria-label="Reactions">
				{REACTIONS.map((e) => (
					<Button key={e} variant={e === on ? "secondary" : "ghost"} size="icon-sm" aria-pressed={e === on} aria-label={`React with ${e}`} className="text-base" onClick={() => (setOpen(false), void store.react(tab, task, part, e))}>{e}</Button>
				))}
			</PopoverContent>
		</Popover>
	);
}

/** The pin of a message, if any, listened for as its reaction is. */
const usePinned = (tab: Tab, task: number, part: "prompt" | "answer"): string | undefined => useSyncExternalStore(tab.subscribe, () => store.pinOf(tab.agent, task, part));

/** The pin and the reaction on a bubble's lower edge; a click takes either off. */
function MessageMarks({ tab, task, part }: { tab: Tab; task: number; part: "prompt" | "answer" }) {
	const on = useReaction(tab, task, part);
	const pinned = usePinned(tab, task, part);
	if (!on && !pinned) return null;
	return (
		<BubbleReactions align={part === "prompt" ? "start" : "end"} className="ring-background">
			{pinned ? <Button variant="ghost" size="icon-xs" className="rounded-full" data-slot="pinned" aria-label="Pinned. Unpin the message" onClick={() => void store.unpinMessage(tab.agent, pinned)}><PinIcon /></Button> : null}
			{on ? <Button variant="ghost" size="xs" data-slot="reaction" className="h-6 rounded-full px-1.5 text-sm" aria-label={`Your reaction ${on}. Take it off`} onClick={() => void store.react(tab, task, part, on)}>{on}</Button> : null}
		</BubbleReactions>
	);
}

/**
 * Beside a bubble: reply, and a menu of the rest. The same on both sides. Shown while the pointer or
 * the focus is on the message, and always on a touch screen. `onUndo` takes the conversation back to before the message.
 */
function MessageTools({ at, text, tab, bubbleId, task, onReply, onQuote, onBranch, onUndo, react }: { at?: number; /** The message a reaction or a pin goes on; none where there is no agent of this pine to tell. */ react?: { task: number; part: "prompt" | "answer" }; text: string; tab: Tab; bubbleId: string; task?: number; onReply?: () => void; onQuote?: () => void; onBranch?: () => void; onUndo?: () => void }) {
	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	const more = useRef<HTMLButtonElement>(null);
	const speaking = snap.speakingSource === "bubble" && snap.speakingBubbleId === bubbleId;
	const reading = !speaking && isBubbleReadGlobally(snap, tab, { task, text });
	// A phone has no room for three buttons beside a bubble: reply and react are in the menu there.
	const phone = useIsMobile();
	const on = useReaction(tab, react?.task ?? -1, react?.part ?? "answer");
	const pinned = usePinned(tab, react?.task ?? -1, react?.part ?? "answer");
	const items: MenuEntry[] = [
		...(phone && onReply ? [{ id: "reply", label: "Reply" }] : []),
		...(phone && react ? [{ id: "react", label: "React", items: REACTIONS.map((e) => ({ id: `react:${e}`, label: e, checked: e === on })) }] : []),
		...(react ? [{ id: "pin", label: pinned ? "Unpin" : "Pin" }] : []),
		{ id: "copy", label: "Copy" },
		...(onQuote ? [{ id: "quote", label: "Quote" }] : []),
		...(supportsSpeech(store.platform) ? [{ id: "speak", label: speaking ? "Stop reading" : "Read aloud", enabled: !reading }] : []),
		...(canShareText() ? [{ id: "share", label: "Share…" }] : []),
		...(onBranch ? [{ id: "branch", label: "Branch from here" }] : []),
		...(onUndo ? [{ id: "sep", label: "", separator: true }, { id: "undo", label: "Undo from here…", danger: true }] : []),
	];
	const pick = (id: string) => {
		if (id === "reply") onReply?.();
		if (id.startsWith("react:") && react) void store.react(tab, react.task, react.part, id.slice("react:".length));
		if (id === "pin" && react) void (pinned ? store.unpinMessage(tab.agent, pinned) : store.pinMessage(tab, react.task, react.part, text));
		if (id === "copy") void navigator.clipboard.writeText(text).then(() => store.flash("Copied the message.", "good"), () => store.flash("Could not copy the message.", "warn"));
		if (id === "quote") onQuote?.();
		if (id === "speak") readAloud.toggleBubble(tab, bubbleId, text);
		if (id === "share") void shareText(text, { anchor: anchorOf(more.current) });
		if (id === "branch") onBranch?.();
		if (id === "undo") onUndo?.();
	};
	return (
		<div data-part="actions" className="mb-1.5 flex shrink-0 self-end text-muted-foreground opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 group-data-[align=end]/message:flex-row-reverse has-data-popup-open:opacity-100 has-aria-expanded:opacity-100 [@media(hover:none)]:opacity-100">
			{onReply && !phone ? (
				<HoverTooltip>
					<TooltipTrigger render={<Button variant="ghost" size="icon-sm" data-action="reply" aria-label="Reply to the message" onClick={onReply} />}><ReplyIcon /></TooltipTrigger>
					<TooltipContent>Reply</TooltipContent>
				</HoverTooltip>
			) : null}
			{react && !phone ? <ReactButton tab={tab} {...react} /> : null}
			<DropdownMenu>
				<HoverTooltip>
					<TooltipTrigger render={<DropdownMenuTrigger render={<Button ref={more} variant="ghost" size="icon-sm" className="max-md:rounded-full" data-action="more" aria-label="More for the message" />} />}><EllipsisIcon /></TooltipTrigger>
					<TooltipContent>More</TooltipContent>
				</HoverTooltip>
				<DropdownMenuContent align="center" className="w-auto min-w-44">
					{at ? <DropdownMenuGroup><DropdownMenuLabel>{new Date(at).toLocaleString()}</DropdownMenuLabel></DropdownMenuGroup> : null}
					<MenuEntries items={items} onPick={pick} />
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}

/** Undoes from a message on, which also takes back what the work after it changed in files. Asked first. */
async function undoFrom(tab: Tab, task: number, answer: boolean): Promise<void> {
	const sure = await store.pick({
		title: "Undo from here?",
		items: [
			{ value: "yes", label: "Undo", tone: "bad", about: `${answer ? "Your message before this answer" : "This message"} and everything after it go, and so do the file changes made since. The agent forgets them. Redo brings them back until you send another message.` },
			{ value: "no", label: "Cancel" },
		],
	});
	if (sure === "yes") await store.undo(tab, false, task);
}

/**
 * Under a message of the owner's that the daemon can take back: when it was sent, going back to before it (it and
 * everything after it are taken back, and it returns to the message box), and copying it. `last`: the owner's last
 * message, which the shortcut takes back.
 */
export function OwnerActions({ at, text, last, tab, bubbleId, onRewind, onBranch }: { at?: number; text?: string; last?: boolean; tab?: Tab; bubbleId?: string; onRewind?: () => void; onBranch?: () => void }) {
	// Where every message shows its time, it stands under the message already.
	const shown = useMessageTimes();
	// As stock's Message footer: a value in font-normal beside ghost icon buttons, the footer's gap-2 between them.
	return (
		<>
			{at && !shown ? <When at={at} /> : null}
			{/* The buttons together, tighter than the time is to them: no gap of their own. */}
			<div className="flex">
				{onRewind ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="rewind" aria-label="Go back to before this message" onClick={onRewind} />}>
							<Undo2Icon />
						</TooltipTrigger>
						<UndoTip last={last} />
					</HoverTooltip>
				) : null}
				{onBranch ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="branch" aria-label="Branch from here" onClick={onBranch} />}>
							<GitBranchIcon />
						</TooltipTrigger>
						<TooltipContent>Branch from here: a new conversation with what was said up to this message. This one stays as it is.</TooltipContent>
					</HoverTooltip>
				) : null}
				{text?.trim() ? <CopyMessageButton text={text} /> : null}
				{text?.trim() ? <ShareMessageButton text={text} /> : null}
				{tab && bubbleId && text?.trim() ? <SpeakMessageButton tab={tab} bubbleId={bubbleId} text={text} /> : null}
			</div>
		</>
	);
}

/**
 * Under a settled answer of the agent's: copying it, sharing it, reading it aloud, quoting it into the composer, quoting it with a dedicated
 * reply box, and when it arrived. Mirrors `OwnerActions` on the start side.
 */
export function AnswerActions({ at, stats, text, tab, bubbleId, task, onQuote, onReply }: { at?: number; stats?: Stats; text?: string; tab?: Tab; bubbleId?: string; task?: number; onQuote?: () => void; onReply?: () => void }) {
	const shown = useMessageTimes();
	const actions = useRef<HTMLDivElement>(null);
	const hasText = Boolean(text?.trim());
	const statsLine = answerStatsText(stats);
	if (!hasText && !at && !statsLine) return null;
	return (
		<>
			{hasText ? (
				<div ref={actions} className="flex">
					<CopyMessageButton text={text!} />
					<ShareMessageButton text={text!} />
					{tab && bubbleId ? <SpeakMessageButton tab={tab} bubbleId={bubbleId} text={text!} task={task} /> : null}
					{onQuote ? (
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="quote" aria-label="Quote the message" onClick={onQuote} />}>
								<QuoteIcon />
							</TooltipTrigger>
							<TooltipContent side="bottom" sideOffset={messageTipOffset(actions)}>Quote</TooltipContent>
						</HoverTooltip>
					) : null}
					{onReply ? (
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="reply" aria-label="Reply to the message" onClick={onReply} />}>
								<ReplyIcon />
							</TooltipTrigger>
							<TooltipContent side="bottom" sideOffset={messageTipOffset(actions)}>Quote this message and reply to it</TooltipContent>
						</HoverTooltip>
					) : null}
				</div>
			) : null}
			{(at && !shown) || statsLine ? (
				<span className="flex min-w-0 items-center gap-1.5 font-normal tabular-nums">
					{at && !shown ? <When at={at} /> : null}
					{at && !shown && statsLine ? <span aria-hidden="true" className="shrink-0">·</span> : null}
					{statsLine ? <span data-part="stats" className="min-w-0 truncate" title={statsLine}>{statsLine}</span> : null}
				</span>
			) : null}
		</>
	);
}

/** Edit / cancel icon buttons for a waiting (steered or queued) message. */
function WaitingActions({ tab, task, editLabel, editTip, cancelLabel, cancelTip }: { tab: Tab; task: number; editLabel: string; editTip: string; cancelLabel: string; cancelTip: string }) {
	return (
		<span className="flex">
			<HoverTooltip>
				<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="edit-waiting" aria-label={editLabel} onClick={() => void store.withdrawWaiting(tab, task, true)} />}>
					<PencilIcon />
				</TooltipTrigger>
				<TooltipContent>{editTip}</TooltipContent>
			</HoverTooltip>
			<HoverTooltip>
				<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="cancel-waiting" aria-label={cancelLabel} onClick={() => void store.withdrawWaiting(tab, task, false)} />}>
					<XIcon />
				</TooltipTrigger>
				<TooltipContent>{cancelTip}</TooltipContent>
			</HoverTooltip>
		</span>
	);
}

/**
 * Under a message that was given to running work: whether that work has read it. Until it has, it
 * can be sent now (stopping the step under way), pulled back into the input box to edit, or cancelled.
 */
function SteerLine({ tab, steer }: { tab: Tab; steer: Steer }) {
	if (steer.read) return <span data-slot="steer" data-state="read" className="font-normal">read {new Date(steer.read).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>;
	// Work that ended without reading it: it is answered on its own, next.
	if (!tab.running.has(steer.into)) return null;
	// Muted status beside a compact outline Send now button and quiet ghost icon actions (as OwnerActions).
	return (
		<span data-slot="steer" data-state="unread" className="flex flex-wrap items-center justify-end gap-1.5">
			<span className="font-normal">not read yet</span>
			<span className="flex items-center gap-0.5">
				<HoverTooltip>
					<TooltipTrigger render={<Button variant="outline" size="xs" data-action="send-now" onClick={() => void store.sendNow(tab, steer)} />}>Send now</TooltipTrigger>
					<TooltipContent>Interrupts the agent, hands it this message, and lets it continue</TooltipContent>
				</HoverTooltip>
				<WaitingActions tab={tab} task={steer.task} editLabel="Edit message" editTip="Edit: pulls this message back into the input box before the agent reads it" cancelLabel="Cancel message" cancelTip="Cancel: removes this message before the agent reads it" />
			</span>
		</span>
	);
}

/** Under a message waiting to start (queued after the current work, or waiting for a model slot): pull it back to edit, or cancel it. */
function QueuedLine({ tab, task, editable }: { tab: Tab; task: number; editable: boolean }) {
	const slot = tab.queued.get(task);
	const label = slot ? `queued · ${queuePlace(slot)}` : "queued, after the current work";
	if (!editable) return <span data-slot="queued" className="font-normal">{label}</span>;
	return (
		<span data-slot="queued" className="flex flex-wrap items-center justify-end gap-1">
			<span className="font-normal">{label}</span>
			<WaitingActions tab={tab} task={task} editLabel="Edit queued message" editTip="Edit: pulls this message back into the input box before it starts" cancelLabel="Cancel queued message" cancelTip="Cancel: removes this queued message before it starts" />
		</span>
	);
}

/** A task's recorded steps, grouped into the same `Work` rails a conversation uses. Drawn in the View inspector. */
export function TranscriptEntries({ entries, taskId, agent, live, startedAt, finishedAt, ms }: { entries: readonly TranscriptEntry[]; taskId: number; agent: string; live: boolean; startedAt: number; finishedAt?: number; ms?: number }) {
	const saved = useRef<{ taskId: number; state: Map<number, WorkItem> }>({ taskId, state: new Map() });
	if (saved.current.taskId !== taskId) saved.current = { taskId, state: new Map() };
	const items = useMemo(() => {
		const built = transcriptItems(entries, { taskId, agent, live, startedAt, finishedAt, ms });
		let workIdx = 0;
		return built.map((item, i) => {
			if (item.t !== "work") return { ...item, id: i, v: 0 };
			const idx = workIdx++;
			const prev = saved.current.state.get(idx);
			const next: WorkItem = { ...item, id: i, v: 0, open: prev?.open, openGroups: prev?.openGroups };
			saved.current.state.set(idx, next);
			return next;
		});
	}, [entries, taskId, agent, live, startedAt, finishedAt, ms]);
	const where: Where = { agent };
	return (
		<>
			{items.map((item) => {
				if (item.t === "user") return <OwnerTurn key={item.id} text={item.text} from={item.from} where={where} />;
				if (item.t === "work") return <Work key={item.id} item={item} where={where} />;
				return (
					<Message key={item.id}>
						<MessageContent>
							<Markdown text={item.text} where={where} />
						</MessageContent>
					</Message>
				);
			})}
		</>
	);
}

/**
 * An approval or sign-in choice in the conversation transcript, once it is settled: one line, which opens on all that
 * was asked. While it is open its card above the composer (`ComposerDock`) says it, so the transcript has nothing.
 */
function ApprovalCard({ item }: { item: Extract<Item, { t: "approval" }> }) {
	const { req, state } = item;
	if (state === "open") return null;
	const question = isPick(req);
	if (question && state !== "gone") return <QuestionTrace data-item="approval" data-state={state} question={req.summary} answer={item.answer} answered={state === "allowed"} by={item.by} />;
	const head = state === "gone" ? "No longer open" : state === "allowed" ? "Allowed" : "Denied";
	const about = state === "gone" ? "pine restarted, or the question timed out" : [item.by ? `(${item.by})` : "", item.always && req.remember ? `${req.remember} will not ask again in this conversation` : ""].filter(Boolean).join(" · ");
	return (
		<Trace data-item="approval" data-state={state}>
			<TraceCollapsible>
				<TraceCollapsibleTrigger>
					<TraceLine>
						<TraceIcon>{state === "allowed" ? <CheckIcon /> : <XIcon />}</TraceIcon>
						<TraceTitle title={approvalHeadline(req)}>{[head, question ? "" : req.tool, approvalLine(req)].filter(Boolean).join(" · ")}</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				{about ? <TraceDescription className="ps-6 text-sm wrap-anywhere text-muted-foreground select-text">{about}</TraceDescription> : null}
				<TraceCollapsibleContent>
					<Printed sm text={approvalWhole(req)} />
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/** Match settled `questions` items to their answering owner message, and identify pure option replies absorbed into the card. */
export function resolveQuestionAnswers(
	items: ReadonlyArray<Item>,
	tab?: Tab,
	openQTask?: number,
): {
	answers: Map<number, { answer: Extract<Item, { t: "user" }>; absorbed: boolean }>;
	absorbedInto: Map<number, number>;
} {
	const answers = new Map<number, { answer: Extract<Item, { t: "user" }>; absorbed: boolean }>();
	const absorbedInto = new Map<number, number>();
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.t !== "questions" || item.task === openQTask) continue;
		const all = item.asked.filter(Boolean);
		if (!all.length) continue;
		let answerIdx = -1;
		let absorbableGap = true;
		for (let j = i + 1; j < items.length; j++) {
			const next = items[j];
			if (next.t === "user") {
				answerIdx = j;
				break;
			}
			if (next.t === "questions") break;
			if (next.t === "answer" && next.task !== item.task) break;
			if (
				next.t !== "note" &&
				next.t !== "work" &&
				!(next.t === "answer" && next.task === item.task) &&
				!(next.t === "steps" && next.task === item.task)
			) {
				absorbableGap = false;
			}
		}
		if (answerIdx < 0) continue;
		const answer = items[answerIdx] as Extract<Item, { t: "user" }>;
		const parsed = parseQuestionAnswer(all, answer.text, questionNumbers(item.asked, all));
		const queued = answer.waits !== undefined || (tab && answer.task !== undefined && tab.queued.has(answer.task));
		const absorbed =
			absorbableGap &&
			parsed.exact &&
			!answer.files?.length &&
			!answer.images?.length &&
			!answer.quotes?.length &&
			!answer.references?.length &&
			!answer.steer &&
			!queued;
		answers.set(item.id, { answer, absorbed });
		if (absorbed) absorbedInto.set(answerIdx, i);
	}
	return { answers, absorbedInto };
}

/**
 * A turn's questions in the conversation, by the rule of open questions (`openQuestions`): one line
 * each while their card above the composer shows them; in full, read only, while the owner folded the
 * card away or turned it off (Settings > General); inline with option chips and a Change action once
 * closed. Pure question replies following the questions (even after same-turn closing text or notes)
 * are absorbed into the card (with their `OwnerActions` attached below) so the chosen answer is not
 * duplicated in a separate bubble.
 */
function Questions({ item, tab, open, answer, absorbed, last }: {
	item: Extract<Item, { t: "questions" }>;
	tab: Tab;
	open?: boolean;
	answer?: Extract<Item, { t: "user" }>;
	absorbed?: boolean;
	last?: boolean;
}) {
	if (open) return <LiveQuestions item={item} tab={tab} />;
	const all = item.asked.filter(Boolean);
	const numbers = questionNumbers(item.asked, all);
	const parsed = answer ? parseQuestionAnswer(all, answer.text, numbers) : undefined;
	const task = tab.kind === "chat" ? answer?.task : undefined;
	const editTip = task !== undefined ? <UndoTip last={last} answer /> : undefined;
	const resolveMedia = (file: string) => media.workspace(item.agent, file, tab.session);
	const card = (
		<AnsweredQuestions
			data-item="questions"
			data-state="closed"
			data-quote-task={item.task}
			data-quote-part="questions"
			questions={all}
			numbers={numbers}
			from={`${agentName(item.agent)} asks`}
			picked={parsed?.picked}
			typed={parsed?.typed}
			exact={parsed?.exact}
			resolveMedia={resolveMedia}
			onEdit={task !== undefined ? (questionIndex) => void store.undo(tab, false, task, questionIndex) : undefined}
			editTip={editTip}
		/>
	);
	if (!absorbed || !answer) return card;
	const showFooter = task !== undefined || Boolean(answer.from);
	return (
		<div
			className="group/message flex w-full min-w-0 flex-col gap-1.5"
			onContextMenu={task === undefined ? undefined : (e) => {
				if (e.defaultPrevented || window.getSelection()?.toString()) return;
				e.preventDefault();
				void branchMenu(tab, task);
			}}
		>
			{card}
			<MessageTime at={answer.at} className="justify-end" />
			{showFooter ? (
				<MessageFooter data-part="actions" className="justify-end gap-2 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-data-[audio=playing]:opacity-100 [@media(hover:none)]:opacity-100">
					{answer.from ? <span className="font-normal">via {answer.from}</span> : null}
					{task !== undefined ? (
						<OwnerActions
							at={answer.at}
							text={answer.text}
							last={last}
							tab={tab}
							bubbleId={`u:${tab.id}:${answer.id}`}
							onRewind={() => void store.undo(tab, false, task)}
							onBranch={() => void (tab.folder ? branchMenu(tab, task) : store.branch(tab.agent, tab.session, task))}
						/>
					) : null}
				</MessageFooter>
			) : null}
		</div>
	);
}

/** Subscribes to `tab` and `store` only while this turn's questions are actually open (avoids subscriptions on historical turns). */
function LiveQuestions({ item, tab }: { item: Extract<Item, { t: "questions" }>; tab: Tab }) {
	useModel(tab);
	useModel(store);
	const all = item.asked.filter(Boolean);
	// The turn's open questions; those it asked before a message the owner steered into it are answered by it.
	const open = store.openQuestions(tab);
	const asking = open?.task === item.task ? open.asked : [];
	const answered = all.filter((q) => !asking.includes(q));
	const state = !asking.length ? "closed" : store.shownQuestions(tab)?.task === item.task ? "open" : "folded";
	const quote = { "data-quote-task": item.task, "data-quote-part": "questions" };
	const resolveMedia = (file: string) => media.workspace(item.agent, file, tab.session);
	const lines = (questions: AskedQuestion[], state: string) => <AskedLines data-item="questions" data-state={state} {...quote} questions={questions} numbers={questionNumbers(item.asked, questions)} />;
	if (state === "closed") return <AnsweredQuestions data-item="questions" data-state="closed" {...quote} questions={all} numbers={questionNumbers(item.asked, all)} from={`${agentName(item.agent)} asks`} resolveMedia={resolveMedia} />;
	return (
		<>
			{answered.length > 0 && <AnsweredQuestions data-item="questions" data-state="closed" {...quote} questions={answered} numbers={questionNumbers(item.asked, answered)} from={`${agentName(item.agent)} asks`} resolveMedia={resolveMedia} />}
			{state === "folded" ? <AskedInFull data-item="questions" data-state={state} {...quote} questions={asking} numbers={questionNumbers(item.asked, asking)} from={`${agentName(item.agent)} asks`} resolveMedia={resolveMedia} /> : lines(asking, state)}
		</>
	);
}

/** The agent's list of steps (its todo tool, Plan): how far it is, and each step. */
function Steps({ items, live }: { items: Array<{ text: string; status: string }>; live: boolean }) {
	const done = items.filter((t) => t.status === "done").length;
	// A step in work that nobody works on (the turn was stopped, pine was restarted) is drawn still, not running.
	const doing = (t: { status: string }) => t.status === "in_progress" && live;
	return (
		<Trace data-item="steps">
			<TraceCollapsible defaultOpen>
				<TraceCollapsibleTrigger>
					<TraceLine status={items.some(doing) ? "running" : undefined}>
						<TraceIcon>
							<ListChecksIcon />
						</TraceIcon>
						<TraceTitle className={STEPPED}>Steps</TraceTitle>
						<TraceDescription className="text-muted-foreground">{done} of {items.length} done</TraceDescription>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<Trace>
						{items.map((t, i) => (
							<TraceLine key={i} className={cn("data-[status=pending]:opacity-100", t.status === "in_progress" && "font-medium text-foreground")} status={doing(t) ? "running" : t.status === "done" ? undefined : "pending"}>
								<TraceIcon>{t.status === "done" ? <CircleCheckIcon /> : t.status === "in_progress" ? <CircleDotIcon /> : <CircleIcon />}</TraceIcon>
								<TraceTitle className={cn("select-text", TRACE_SUBJECT, STEPPED)} title={t.text}>{t.text}</TraceTitle>
							</TraceLine>
						))}
					</Trace>
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/**
 * What came of taking a message back or bringing one back, in one quiet line like a checkpoint's: what was done,
 * its details behind a button (which message, how many, which files where, what an undo never takes back: said
 * every time), and the way back beside it. What has to be seen at once (a file left as it was, the daemon's note)
 * is a warning of its own below.
 */
function UndoNote({ item }: { item: Extract<Item, { t: "note" }> }) {
	const warnings = item.lines?.filter((l) => l.text) ?? [];
	return (
		// One scroller item holds the note and its warnings: they stack a stock step apart.
		<div className="flex flex-col gap-2">
			{/* The tone and the kind are said as data: the tests find the note by them. As stock's Checkpoint: the
			    label and its buttons in the MarkerContent, inline-flex with a gap-2. */}
			<Marker data-tone={item.tone} data-kind={item.kind} className="select-text">
				<MarkerIcon>
					<Undo2Icon />
				</MarkerIcon>
				<MarkerContent className="inline-flex items-center gap-2">
					{item.text}
					{item.more?.length ? (
						<Popover>
							<PopoverTrigger render={<Button variant="ghost" size="icon-xs" data-action="more" aria-label="Details" />}>
								<InfoIcon />
							</PopoverTrigger>
							<PopoverContent align="start" className="wrap-anywhere">
								{item.more.map((m, i) => (
									<p key={i}>{m}</p>
								))}
							</PopoverContent>
						</Popover>
					) : null}
					{item.action ? <Button variant="outline" size="xs" data-action="redo" aria-label={item.action.aria} onClick={item.action.run}>{item.action.label}</Button> : null}
				</MarkerContent>
			</Marker>
			{warnings.map((l, i) => (
				<Marker key={i} data-tone={l.tone ?? "warn"} className="select-text">
					<MarkerIcon className={cn(MARKER_ICON_TOP, NOTE_TONE.warn)}>
						<TriangleAlertIcon />
					</MarkerIcon>
					<MarkerContent>{l.text}</MarkerContent>
				</Marker>
			))}
		</div>
	);
}

/**
 * An ephemeral side question (`/btw`): framed as a compact Card so it reads clearly as an aside
 * outside the conversation history, with live streaming, cancel, copy, and dismiss controls.
 */
function BtwCard({ item, tab }: { item: Extract<Item, { t: "btw" }>; tab: Tab }) {
	const where: Where = {
		agent: tab.agent,
		session: tab.kind === "chat" ? tab.session : undefined,
		localFiles: tab.kind === "chat" ? true : undefined,
	};
	return (
		<Card size="sm" data-item="btw" data-state={item.live ? "live" : item.error ? "error" : "done"}>
			<CardHeader>
				<CardTitle className="flex min-w-0 items-baseline gap-2 select-text">
					<Badge variant="outline" className="shrink-0"><code>btw</code></Badge>
					<span className="min-w-0 wrap-anywhere">{item.question}</span>
				</CardTitle>
				<CardDescription>Aside · not saved to the conversation</CardDescription>
				<CardAction className="flex items-center gap-0.5">
					{item.live ? (
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="cancel-btw" aria-label="Cancel side question" onClick={() => void store.cancelBtw(tab, item)} />}>
								<SquareIcon />
							</TooltipTrigger>
							<TooltipContent side="bottom">Cancel</TooltipContent>
						</HoverTooltip>
					) : item.text ? (
						<CopyMessageButton text={item.text} />
					) : null}
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="dismiss-btw" aria-label="Dismiss side question" onClick={() => store.dismissBtw(tab, item)} />}>
							<XIcon />
						</TooltipTrigger>
						<TooltipContent side="bottom">Dismiss</TooltipContent>
					</HoverTooltip>
				</CardAction>
			</CardHeader>
			<CardContent className="select-text">
				{item.error ? (
					<p className="text-destructive">{item.error}</p>
				) : item.text ? (
					<Markdown text={item.text} live={item.live} where={where} />
				) : item.live ? (
					<span className="shimmer text-muted-foreground">Thinking…</span>
				) : (
					<p className="text-muted-foreground">No answer.</p>
				)}
			</CardContent>
		</Card>
	);
}

/**
 * A compaction boundary in the conversation: shows progress while shortening, and once done
 * expands inline to reveal the Markdown summary that replaced earlier turns.
 */
function CompactionRow({ item, tab }: { item: Extract<Item, { t: "compact" }>; tab: Tab }) {
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const tokens = formatCompactionTokens(item.tokensBefore, item.tokensAfter);
	const expandable = item.status === "done" && Boolean(item.summary || (item.hasSummary && !item.missing));
	const onOpenChange = (next: boolean) => {
		setOpen(next);
		if (next && !item.summary && item.hasSummary && !item.missing && !loading) {
			setLoading(true);
			void store.loadCompactionSummary(tab, item).finally(() => setLoading(false));
		}
	};
	if (!expandable) {
		return (
			<Trace data-item="compact" data-status={item.status}>
				<TraceLine status={item.status === "running" ? "running" : item.status === "failed" ? "error" : undefined}>
					<TraceIcon>
						<FoldVerticalIcon />
					</TraceIcon>
					<TraceTitle className={cn(TRACE_SUBJECT, STEPPED)}>{item.status === "running" ? "Shortening the conversation…" : item.text}</TraceTitle>
					{tokens ? <TraceDescription className="max-w-1/2 wrap-anywhere text-muted-foreground">{tokens}</TraceDescription> : null}
				</TraceLine>
			</Trace>
		);
	}
	return (
		<Trace data-item="compact" data-status="done">
			<TraceCollapsible open={open} onOpenChange={onOpenChange}>
				<TraceCollapsibleTrigger>
					<TraceLine>
						<TraceIcon>
							<FoldVerticalIcon />
						</TraceIcon>
						<TraceTitle className={cn(TRACE_SUBJECT, STEPPED)}>Conversation summarised</TraceTitle>
						{tokens ? <TraceDescription className="max-w-1/2 wrap-anywhere text-muted-foreground">{tokens}</TraceDescription> : null}
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					{item.summary ? (
						<div data-part="compact-summary" className="select-text">
							<Markdown text={formatCompactionSummary(item.summary)} where={{ agent: tab.agent, session: tab.kind === "chat" ? tab.session : undefined, localFiles: tab.kind === "chat" ? true : undefined }} />
						</div>
					) : loading ? (
						<div className="flex flex-col gap-2 py-1">
							<Skeleton className="h-4 w-3/4" />
							<Skeleton className="h-4 w-1/2" />
						</div>
					) : (
						<p className="text-muted-foreground">Summary is no longer available.</p>
					)}
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

/** The menu of a message of the owner's: what can be done from it. */
async function branchMenu(tab: Tab, task: number): Promise<void> {
	const picked = await contextMenu([{ id: "branch", label: "Branch from here" }, ...(tab.repo || tab.worktree ? [{ id: "worktree", label: "Branch from here into a worktree" }] : [])]);
	if (picked === "branch" || picked === "worktree") await store.branch(tab.agent, tab.session, task, picked === "worktree");
}

/** Full sidebar-sized squircle avatar for human guests (matching Pine's AgentAvatar corner radius). */
function RoomHumanAvatar({ name }: { name: string }) {
	return (
		<span
			className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-secondary text-xs font-semibold text-secondary-foreground ring-1 ring-border/70"
			aria-hidden="true"
		>
			{name.slice(0, 1).toUpperCase()}
		</span>
	);
}

/** One item of a conversation, drawn as what it is. */
export const Row = memo(function Row({ item, tab, last, lastAnswer, openQuestions, answer, absorbed, isRoom, seenReceipt, silentGroup, hideDesignFrameChips }: { item: Item; v: number; tab: Tab; /** The owner's last message that can be taken back: the one the shortcut takes back. */ last?: boolean; /** The last settled assistant answer in the conversation (keeps its footer metrics visible at rest). */ lastAnswer?: boolean; openQuestions?: boolean; answer?: Extract<Item, { t: "user" }>; answerV?: number; absorbed?: boolean; isRoom?: boolean; seenReceipt?: { seenBy: string[] }; silentGroup?: SilentEventGroup; silentGroupSig?: string; hideDesignFrameChips?: boolean }) {
	const body = rowContent(item, tab, last, lastAnswer, openQuestions, answer, absorbed, isRoom, seenReceipt, silentGroup, hideDesignFrameChips);
	return body ? <LightboxGroupProvider groupId={String(item.id)}>{body}</LightboxGroupProvider> : null;
});

function rowContent(item: Item, tab: Tab, last?: boolean, lastAnswer?: boolean, openQuestions?: boolean, answer?: Extract<Item, { t: "user" }>, absorbed?: boolean, isRoom?: boolean, seenReceipt?: { seenBy: string[] }, silentGroup?: SilentEventGroup, hideDesignFrameChips?: boolean): ReactNode {
	switch (item.t) {
		case "user": {
			const chat = tab.kind === "chat" || tab.kind === "peer-chat";
			const task = tab.kind === "chat" ? item.task : undefined;
			const steer = tab.kind === "chat" ? item.steer : undefined;
			const queuedTask = typeof item.waits === "number" ? item.waits : task !== undefined && tab.queued.has(task) ? task : undefined;
			const branch = () => void (tab.folder ? branchMenu(tab, task!) : store.branch(tab.agent, tab.session, task));
			const userTools = item.text.trim() && (task !== undefined || tab.kind === "peer-chat") ? (
				<MessageTools
					at={item.at}
					text={item.text}
					tab={tab}
					bubbleId={`u:${tab.id}:${item.id}`}
					onReply={task !== undefined ? () => addQuote(tab, item.text, { task, part: "prompt" }, true) : undefined}
					onQuote={task !== undefined ? () => addQuote(tab, item.text, { task, part: "prompt" }, false) : undefined}
					onBranch={task !== undefined ? branch : undefined}
					onUndo={task !== undefined ? () => void undoFrom(tab, task, false) : undefined}
					react={task !== undefined ? { task, part: "prompt" } : undefined}
				/>
			) : undefined;
			const userActions =
				!userTools && (task !== undefined || (tab.kind === "peer-chat" && item.text.trim())) ? (
					<OwnerActions
						at={item.at}
						text={item.text}
						last={task !== undefined ? last : undefined}
						tab={tab}
						bubbleId={`u:${tab.id}:${item.id}`}
						onRewind={task !== undefined ? () => void store.undo(tab, false, task) : undefined}
						onBranch={task !== undefined ? branch : undefined}
					/>
				) : undefined;
			const receiptNode =
				seenReceipt && !steer && queuedTask === undefined ? (
					<span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
						{seenReceipt.seenBy.length > 0 ? (
							<>
								<CheckCheckIcon className="size-3.5 text-info" aria-hidden="true" />
								<span>Seen by {seenReceipt.seenBy.join(", ")}</span>
							</>
						) : (
							<>
								<CheckIcon className="size-3" aria-hidden="true" />
								<span>Sent</span>
							</>
						)}
					</span>
				) : undefined;
			const mark = userTools && task !== undefined ? <MessageMarks tab={tab} task={task} part="prompt" /> : undefined;
			return <OwnerTurn at={item.at} text={item.text} tools={userTools} mark={mark} from={item.from} files={item.files} images={item.images} references={item.references} onOpenReference={(ref) => void store.openTab(ref.agent, ref.session, true, true, undefined, false, true)} designChips={item.designChips} onOpenDesignChip={tab.kind === "chat" ? (chip) => store.focusDesignTarget(tab, { workspace: chip.workspace, scope: chip.scope, file: chip.file || undefined, nodeId: chip.nodeId, selector: chip.selector, lines: chip.lines, source: chip.source }) : undefined} quotes={item.quotes} quoteTask={task ?? steer?.task} onQuote={chat ? (q) => q.source && store.showQuote(tab.key, q.source) : undefined} where={{ agent: tab.agent, session: tab.kind === "chat" ? tab.session : tab.kind === "peer-chat" ? tab.viewSession : undefined }} menu={task === undefined || item.roomOnly ? undefined : () => void branchMenu(tab, task)} footer={item.roomOnly ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UsersIcon className="size-3" />Guests only</span> : steer ? <SteerLine tab={tab} steer={steer} /> : queuedTask !== undefined ? <QueuedLine tab={tab} task={queuedTask} editable={task !== undefined} /> : receiptNode} actions={userActions} />;
		}
		case "guest": {
			const chat = tab.kind === "chat";
			const hasText = Boolean(item.text.trim());
			const guestImages = item.images ?? [];
			const share = chat ? store.shareOf(tab.agent, tab.session) : undefined;
			const matchingGrant = share?.grants.find((g) => g.device === item.name);
			const guestProfile: ParticipantProfile = {
				id: `guest:${matchingGrant?.id ?? item.name}`,
				name: item.name,
				avatar: { id: item.name, neutral: true },
				online: matchingGrant?.online,
				roleLabel: matchingGrant
					? `Guest · ${matchingGrant.role === "collaborator" ? "Collaborator" : matchingGrant.role === "chat" ? "Can chat" : "View only"}`
					: "Guest",
			};
			return (
				<Message align="start" data-item="guest" data-task={item.task}>
					<MessageContent>
						<MessageHeader className="flex items-center gap-2">
							<ParticipantHovercard profile={guestProfile} side="right" align="start">
								<RoomHumanAvatar name={item.name} />
							</ParticipantHovercard>
							<span className="font-medium text-foreground">{item.name}</span>
							<Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal">Guest</Badge>
							{item.at ? <span className="text-xs text-muted-foreground"><When at={item.at} /></span> : null}
						</MessageHeader>
						{hasText ? (
							<Bubble align="start" variant="outline">
								<BubbleContent className="whitespace-pre-wrap select-text">
									<LinkedText text={item.text} />
								</BubbleContent>
							</Bubble>
						) : null}
						{guestImages.length > 0 ? (
							<div className="flex flex-wrap gap-2 pt-1">
								{guestImages.map((img) => (
									<SharedMedia key={img.url} src={img.url} alt={img.name} ariaLabel="Enlarge image" />
								))}
							</div>
						) : null}
						{hasText ? (
							<MessageFooter className="gap-1.5 px-0">
								{chat ? (
									<Button
										variant="ghost"
										size="xs"
										data-action="ask-agent-about-guest"
										className="text-muted-foreground hover:text-foreground"
										onClick={() => store.askAgentAboutGuest(tab, item.name, item.text)}
									>
										<ReplyIcon data-icon="inline-start" />
										Ask {agentName(tab.agent)}
									</Button>
								) : null}
								<CopyMessageButton text={item.text} />
							</MessageFooter>
						) : null}
					</MessageContent>
				</Message>
			);
		}
		case "join": {
			const notice = formatJoinNotice(item.participant);
			return <EventRow label={notice.label} body={notice.body} meta={notice.meta} pine at={item.at} />;
		}
		case "answer": {
			const chat = tab.kind === "chat" || tab.kind === "peer-chat";
			const hasActions = !item.live && Boolean(item.text.trim() || item.at || item.stats);
			const touches = hideDesignFrameChips
				? item.designTouches?.filter((t) => !isDesignFrameTouch(t))
				: item.designTouches;
			const responder = item.responder;
			const isRemoteBot = responder?.kind === "remote-agent";
			const isOtherLocalBot = responder?.kind === "local-agent";
			const where: Where = {
				agent: isOtherLocalBot ? (responder.agentId ?? responder.name) : item.agent,
				session: isOtherLocalBot ? undefined : tab.kind === "chat" ? tab.session : tab.kind === "peer-chat" ? tab.viewSession : undefined,
				localFiles: tab.kind === "chat" && !isRemoteBot && !isOtherLocalBot ? true : undefined,
			};
			const ownAgentInfo = store.agent(isOtherLocalBot ? (responder.agentId ?? responder.name) : item.agent);
			const showBotHeader = Boolean(responder || isRoom);
			const botAvatar = responder
				? {
						id: responder.name,
						color: responder.color ?? ownAgentInfo?.color,
						initials: responder.initials ?? ownAgentInfo?.initials,
						main: !isRemoteBot && Boolean(ownAgentInfo?.main),
					}
				: ownAgentInfo ?? { id: item.agent };
			const botName = responder?.name ?? item.agent;
			const botProfile: ParticipantProfile = {
				id: `agent:${isRemoteBot ? (responder?.grantId ?? "guest") : "host"}:${botName}`,
				name: botName,
				handle: botName,
				avatar: botAvatar,
				online: true,
				roleLabel: isRemoteBot
					? `${responder?.hostName || "Guest"}'s agent`
					: isOtherLocalBot
						? "Your agent · in room"
						: "Host agent",
				hostLabel: isRemoteBot ? responder?.hostName : undefined,
				description: !isRemoteBot ? ownAgentInfo?.description : undefined,
				meta: isRemoteBot && responder?.sandboxed ? ["Sandboxed"] : undefined,
			};
			const answerImages = item.images ?? [];
			const bodyNode = (
				<>
					{answerImages.length > 0 ? (
						<div className="mb-2 flex flex-wrap gap-2">
							{answerImages.map((img) => (
								<div className={MEDIA.box.image} key={img.url}>
									<ImageLightbox src={img.url} alt={img.name} ariaLabel="Enlarge generated image" />
								</div>
							))}
						</div>
					) : null}
					{item.text ? <Markdown text={item.text} live={item.live} where={{ ...where, id: `${tab.id}:${item.id}`, arrived: item.arrived }} /> : null}
					{item.artifacts?.length ? (
						<TurnArtifactsList
							artifacts={item.artifacts}
							resolveUrl={(id, inline, entry) => media.artifact(id, inline, entry)}
							onOpenPanel={() => store.openArtifacts()}
							onReveal={store.local && !store.remote && tab.kind === "chat" && typeof bridge.reveal === "function" ? (p) => void bridge.reveal(p) : undefined}
							revealLabel={SHOW_IN[store.platform] ?? SHOW_IN.darwin}
						/>
					) : null}
				</>
			);
			// An answer goes with the message it answers: only one of the owner's own can be taken back.
			const asked = chat && tab.items.some((it) => it.t === "user" && it.task === item.task);
			const tools = !isRemoteBot && hasActions && item.text.trim() ? (
				<MessageTools
					at={item.at}
					text={item.text}
					tab={tab}
					bubbleId={`a:${tab.id}:${item.id}`}
					task={item.task}
					onReply={chat ? () => addQuote(tab, item.text, { task: item.task, part: "answer" }, true) : undefined}
					onQuote={chat ? () => addQuote(tab, item.text, { task: item.task, part: "answer" }, false) : undefined}
					onUndo={asked ? () => void undoFrom(tab, item.task, true) : undefined}
					react={tab.kind === "chat" ? { task: item.task, part: "answer" } : undefined}
				/>
			) : undefined;
			return (
				<Message data-item="answer" data-responder={responder?.kind ?? (isRoom ? "host-agent" : undefined)} data-quote-task={item.task} data-quote-part="answer">
					<MessageContent>
						{showBotHeader ? (
							<MessageHeader className="mb-1 flex items-center gap-2">
								<ParticipantHovercard profile={botProfile} side="right" align="start">
									<AgentAvatar
										agent={botAvatar}
										size="sm"
										className={isRemoteBot ? "ring-1 ring-border/80 bg-secondary/70" : undefined}
									/>
								</ParticipantHovercard>
								<span className="font-medium text-foreground">{botName}</span>
								{isRemoteBot ? (
									<Badge variant="outline" className="h-5 gap-1 border-info/35 bg-info/5 px-1.5 text-[11px] font-normal text-foreground/80">
										<ShieldCheckIcon className="size-3 text-info" />
										<span>
											{responder.hostName ? `${responder.hostName}'s agent` : "Remote agent"}
											{responder.sandboxed ? " · sandboxed" : ""}
										</span>
									</Badge>
								) : (
									<>
										{isRoom ? (
											<Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">
												Your agent
											</Badge>
										) : null}
										{responder?.sandboxed ? (
											<Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground">
												<ShieldCheckIcon className="size-2.5 text-info" />
												sandboxed
											</Badge>
										) : null}
									</>
								)}
							</MessageHeader>
						) : null}
						{isRemoteBot ? (
							<div className="border-l-2 border-info/55 pl-3.5">{bodyNode}</div>
						) : (
							<div className="flex w-full min-w-0 gap-1">
								<Bubble variant="secondary" className={tools ? "max-w-[calc(100%-5.5rem)] max-md:max-w-[calc(100%-2.75rem)] has-data-[slot=bubble-reactions]:mb-3" : "max-w-[92%]"}>
									<BubbleContent className="rounded-2xl px-3.5 py-2.5">{bodyNode}</BubbleContent>
									{tools && tab.kind === "chat" ? <MessageMarks tab={tab} task={item.task} part="answer" /> : null}
								</Bubble>
								{tools}
							</div>
						)}
						{touches?.length ? (
							<AttachmentGroup
								className="mt-2 flex-wrap overflow-x-visible mask-none"
								aria-label="Design mockups touched in this reply"
							>
								{touches.map((touch: DesignTouch, i: number) => {
									const exportSrc =
										touch.kind === "exported" && touch.frameKind === "image" && touch.workspace && touch.file
											? media.designAsset(item.agent, touch.workspace, touch.file, touch.at, { session: where.session, scope: touch.scope })
											: undefined;
									return (
										<DesignChip
											key={`${touch.scope ?? ""}:${touch.workspace}:${touch.file ?? ""}:${touch.kind}:${i}`}
											agent={item.agent}
											session={where.session}
											{...designTouchChipProps(touch, { processing: item.live })}
											onOpen={chat && touch.kind !== "exported"
												? () => store.focusDesignTarget(tab, {
													workspace: touch.workspace,
													scope: touch.scope,
													file: touch.file,
													kind: touch.kind,
													nodeId: touch.nodeId,
													selector: touch.selector,
													lines: touch.lines,
												})
												: undefined}
											lightbox={exportSrc ? { ...lightboxActions(exportSrc, where), onContextMenu: onMediaContextMenu("image", exportSrc) } : undefined}
											onExportNotice={(msg, tone) => store.flash(msg, tone, tone === "good" ? 2200 : 4000)}
										/>
									);
								})}
							</AttachmentGroup>
						) : null}
						{item.live ? null : tools ? <AnswerMeta at={item.at} stats={item.stats} lastAnswer={lastAnswer} /> : <MessageTime at={item.at} />}
						{hasActions && !tools ? (
							<MessageFooter data-part="actions" className={cn("gap-2 px-0", !lastAnswer && "opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-data-[audio=playing]:opacity-100 [@media(hover:none)]:opacity-100")}>
								<AnswerActions
									at={item.at}
									stats={item.stats}
									text={item.text}
									tab={tab}
									bubbleId={`a:${tab.id}:${item.id}`}
									task={item.task}
									onQuote={chat ? () => addQuote(tab, item.text, { task: item.task, part: "answer" }, false) : undefined}
									onReply={chat ? () => addQuote(tab, item.text, { task: item.task, part: "answer" }, true) : undefined}
								/>
							</MessageFooter>
						) : null}
					</MessageContent>
				</Message>
			);
		}
		case "work":
			return <Work item={item} tab={tab} />;
		case "compact":
			return <CompactionRow item={item} tab={tab} />;
		case "note": {
			if (item.kind === "undo") return <UndoNote item={item} />;
			const ToneIcon = TONE_ICON[item.tone];
			return (
				// The tone is said as data too: the tests find a note by it.
				<Marker data-tone={item.tone} data-kind={item.kind} className="select-text">
					<MarkerIcon className={cn(MARKER_ICON_TOP, NOTE_TONE[item.tone])}>
						<ToneIcon />
					</MarkerIcon>
					<MarkerContent>
						{item.text}
						{item.action ? <Button variant="link" size="xs" aria-label={item.action.aria} onClick={item.action.run}>{item.action.label}</Button> : null}
						{item.lines?.filter((l) => l.text).map((l, i) => (
							<span key={i} className={cn("block", l.tone && NOTE_TONE[l.tone])}>{l.text}</span>
						))}
					</MarkerContent>
				</Marker>
			);
		}
		case "model": {
			// Drawn from what is known now: once a model answers, the notice is gone.
			const problem = store.modelProblemOf(tab);
			const info = store.agent(item.agent);
			const canUseDefault = !tab.model && Boolean(info?.ownModel && store.agents.some((a) => !a.modelProblem));
			return problem ? (
				<ModelNotice
					agent={item.agent}
					model={store.modelOf(tab)}
					problem={problem}
					retry
					actionLabel={canUseDefault ? "Use default model" : store.shouldAutoOpenSetup ? undefined : "Model settings…"}
					onSetup={canUseDefault ? () => void store.useDefaultModel(item.agent) : () => store.openModelSetup(item.agent)}
				/>
			) : null;
		}
		case "event":
			return silentGroup ? (
				<SilentEventGroupRow group={silentGroup} tab={tab} />
			) : (
				<EventRow label={item.label} body={item.body} meta={item.meta} pine={item.pine} steered={item.steered} at={item.at} />
			);
		case "approval":
			return <ApprovalCard item={item} />;
		case "questions":
			return <Questions item={item} tab={tab} open={openQuestions} answer={answer} absorbed={absorbed} last={last} />;
		case "steps":
			return <Steps items={item.items} live={item === tab.steps && (store.isWorking(tab) || (tab.kind === "chat" && store.hasWorkingBackground(tab.agent, tab.session)))} />;
		case "media":
			return item.kind === "image" ? (
				<Picture url={item.url} name={item.name} />
			) : (
				<div className={MEDIA.box[item.kind]}>
					{item.kind === "video" ? <Video className={MEDIA.video} src={item.url} onContextMenu={onMediaContextMenu("video", item.url)} /> : <Sound src={item.url} name={item.name} onContextMenu={onMediaContextMenu("audio", item.url)} />}
					{item.kind === "audio" ? null : <div className={MEDIA.cap}>{item.name}</div>}
				</div>
			);
		case "swarm": {
			const w = item.swarm;
			return (
				<Marker className="select-text" data-item="swarm" data-state={w.status === "active" && w.checking ? "checking" : w.status}>
					<MarkerIcon className={MARKER_ICON_TOP}>{w.status === "done" ? <CheckIcon /> : w.status === "active" ? <UsersIcon /> : <ClockIcon />}</MarkerIcon>
					<MarkerContent>
						swarm · {w.note}
						{item.full ? <span className="block">the job: {short(oneLine(w.objective), 320)}</span> : null}
					</MarkerContent>
				</Marker>
			);
		}
		case "goal": {
			const g = item.goal;
			const wait = g.status !== "met" && g.status !== "active";
			return (
				<Marker className="select-text">
					<MarkerIcon className={MARKER_ICON_TOP}>{g.status === "met" ? <CheckIcon /> : wait ? <ClockIcon /> : <TargetIcon />}</MarkerIcon>
					<MarkerContent>
						goal · {g.note}
						{g.reason ? <span className="block">{short(oneLine(g.reason), 240)}</span> : null}
						{item.full ? <span className="block">the goal: {short(oneLine(g.objective), 320)}</span> : null}
					</MarkerContent>
				</Marker>
			);
		}
		case "btw":
			return <BtwCard item={item} tab={tab} />;
		case "memory":
			return (
				<MemoryUpdateCard
					update={item.update}
					onEdit={(nextText) => store.mutateMemoryUpdate(tab, item, "edit", nextText)}
					onRevert={() => store.mutateMemoryUpdate(tab, item, "revert")}
					onRestore={() => store.mutateMemoryUpdate(tab, item, "restore")}
					onOpenFull={tab.kind === "chat" ? () => store.openAgentFile(item.update.file, item.update.scope) : undefined}
				/>
			);
		case "divider":
			return (
				<Marker variant="separator">
					<MarkerContent>{item.text}</MarkerContent>
				</Marker>
			);
	}
}

const NOOP_SUBSCRIBE = () => () => {};
const ZERO_VERSION = () => 0;

/**
 * Single stable row component for both streaming and settled items.
 * Subscribes to `tab.streamModel` only while `live` is true so finishing a turn (`live: true -> false`)
 * updates in place instead of unmounting and remounting the DOM (preserving selection, `<details>`,
 * Mermaid diagrams, and scroll layout with zero flash).
 */
const TranscriptRow = memo(function TranscriptRow({ item, v, tab, live, last, lastAnswer, stickyAnchor, openQuestions, answer, answerV, absorbed, isRoom, seenReceipt, silentGroup, silentGroupSig, hideDesignFrameChips }: { item: Item; v: number; tab: Tab; live: boolean; last: boolean; lastAnswer?: boolean; stickyAnchor?: boolean; openQuestions: boolean; answer?: Extract<Item, { t: "user" }>; answerV?: number; absorbed?: boolean; isRoom?: boolean; seenReceipt?: { seenBy: string[] }; silentGroup?: SilentEventGroup; silentGroupSig?: string; hideDesignFrameChips?: boolean }) {
	const streamV = useSyncExternalStore(live ? tab.streamModel.subscribe : NOOP_SUBSCRIBE, live ? tab.streamModel.version : ZERO_VERSION);
	if (item.t === "approval" && item.state === "open") return null;
	return (
		<ChatScrollItem messageId={String(item.id)} data-last-user-anchor={stickyAnchor ? "" : undefined}>
			<Row item={item} v={item.v || v} tab={tab} last={last} lastAnswer={lastAnswer} openQuestions={openQuestions} answer={answer} answerV={answerV} absorbed={absorbed} isRoom={isRoom} seenReceipt={seenReceipt} silentGroup={silentGroup} silentGroupSig={silentGroup ? `${silentGroupSig ?? silentGroup.sig}:${live ? streamV : 0}` : undefined} hideDesignFrameChips={hideDesignFrameChips} />
		</ChatScrollItem>
	);
});

/**
 * What undoing a message does, said the same way by both buttons that do it: the wavy line's and a message's own.
 * `last`: the message is the owner's last, which the shortcut undoes too. `answer`: rewinding a question answer.
 */
function UndoTip({ last, answer }: { last?: boolean; answer?: boolean }) {
	return (
		<TooltipContent>
			{answer
				? "Undo this answer and everything after it. The files the agent changed go back to how they were, its replies disappear, and the question card reopens with your previous choices."
				: "Undo this message and everything after it. The files the agent changed go back to how they were, its answers disappear, and your message returns to the message box so you can edit and resend it."}
			{last ? <Kbd>{shortcut("⇧⌘Z")}</Kbd> : null}
		</TooltipContent>
	);
}

/**
 * The point the conversation goes back to (Checkpoint), drawn before the owner's last message: a wavy line with
 * the one undo that is always in view. Earlier messages are gone back to from their own actions (`OwnerActions`).
 */
function Checkpoint({ tab, answer }: { tab: Tab; answer?: boolean }) {
	return (
		<SwirlMarker>
			<MarkerContent className="inline-flex items-center gap-2">
				{answer ? "before your last answer" : "before your last message"}
				<HoverTooltip>
					<TooltipTrigger render={<Button size="xs" variant="outline" onClick={() => void store.undo(tab, false)} />}>Undo</TooltipTrigger>
					<UndoTip last answer={answer} />
				</HoverTooltip>
			</MarkerContent>
		</SwirlMarker>
	);
}

/** pine's welcome letter, bound to the app: what it links to, and words put into this conversation's input. */
function Letter({ tab }: { tab: Tab }) {
	useModel(store);
	const ready = store.service.status === "ready" ? store.service : undefined;
	const home = ready?.home;
	return (
		<WelcomeLetter
			main={agentName(tab.agent)}
			home={home ? tilde(home) : "~/.pine"}
			here={Boolean(home) && !store.remote}
			settings={(section, find) => {
				// (A part of the page to open at, as Settings' own search names one.)
				if (find) store.settingsFind = { find };
				store.openSettings(section);
			}}
			reveal={() => home && void bridge.reveal(home)}
			say={(text) => {
				tab.draft = text;
				tab.touchDraft();
				store.ask_("focus-input");
			}}
		/>
	);
}

/** Where a conversation with an agent begins: who it is, what it runs on and reaches, and what it has. It introduces itself when you first write to it. */
export function Welcome({ tab, skeleton }: { tab?: Tab; /** While the agent is not known yet: its avatar, name, line and badges as stock Skeleton blocks. */ skeleton?: boolean }) {
	if (skeleton || !tab)
		return (
			<Empty data-slot="welcome-skeleton">
				<EmptyHeader>
					<EmptyMedia>
						<AgentAvatar skeleton size="lg" />
					</EmptyMedia>
					<Skeleton className="h-6 w-24" />
					<Skeleton className="h-4 w-48" />
				</EmptyHeader>
				<EmptyContent>
					<WelcomeBadgesSkeleton />
				</EmptyContent>
			</Empty>
		);
	return <WelcomeCard tab={tab} />;
}

/** The count badges' places, at a badge's height (h-5), held while the agent's detail loads, so that nothing moves when it lands. */
function WelcomeBadgesSkeleton({ count = 3 }: { count?: number }) {
	return (
		<>
			{Array.from({ length: count }, (_, i) => <Skeleton key={i} className="h-5 w-20 rounded-4xl" />)}
		</>
	);
}

function WelcomeCard({ tab }: { tab: Tab }) {
	useModel(store);
	useModel(tab);
	const peer = tab.kind === "peer-chat";
	const info = store.sidebarAgent(tab.agent);
	const peerTarget = peer ? store.peerAgentEntry(tab.agent) : undefined;
	const [has, setHas] = useState<AgentDetail>();
	// Whether the detail was asked for and answered (or refused), so the badges' places are held until then.
	const [asked, setAsked] = useState<string>();
	useEffect(() => {
		if (peer) return;
		let live = true;
		// Brief detail skips the synchronous 5000-file workspace walk and is cached across empty tabs.
		store.agentBrief(tab.agent).then((d) => live && (setHas(d), setAsked(tab.agent)), () => live && setAsked(tab.agent));
		return () => {
			live = false;
		};
	}, [peer, tab.agent]);
	// The main agent without a model that answers: said once in a toast that stays, with the way to "Onboarding".
	const problem = !peer && info?.main && !tab.model ? info.modelProblem : undefined;
	const tabProblem = peer ? undefined : store.modelProblemOf(tab);
	const othersWork = Boolean(problem) && store.agents.some((a) => !a.modelProblem);
	useEffect(() => {
		if (!problem) return;
		// Short, for the stock toast's row: its action says the rest.
		store.noModelNotice(
			othersWork
				? { title: `${info!.id} needs a model`, description: info!.model ? `${info!.model} can't answer right now.` : "It can't answer you yet." }
				: { title: "Connect a model first", description: "Your agents can't answer you yet." },
		);
	}, [problem, othersWork, info?.id, info?.model]);
	const h = has?.holdings;
	const counts: Array<[string, number]> = h ? [["skill", h.skills.length], ["event source", h.sources.length], ["schedule", h.schedules.length], ["MCP server", h.servers.length], ["conversation", h.conversations.length]] : [];
	return (
		<Empty data-quote-source="welcome">
			<EmptyHeader className="w-full max-w-lg">
				<EmptyMedia>
					<AgentAvatar agent={{ id: tab.agent, color: info?.color, initials: info?.initials, ...lookOf(info), main: info?.main }} size="lg" />
				</EmptyMedia>
				<EmptyTitle className="max-w-full wrap-anywhere">
					{tab.isDraft ? (
						<h1 data-slot="welcome-name">
							<AgentPicker
								agents={store.agents}
								peerAgents={store.peerAgents}
								scope={[tab.agent]}
								onPick={(next) => next[0] && store.setDraftAgent(tab, next[0])}
								onPickPeer={(entry) => store.switchDraftToPeerChat(tab, entry)}
								showActivity={false}
								multiple={false}
								showNewAgent={false}
								side="bottom"
								align="center"
								tooltip="Switch agent before sending the first message"
								trigger={
									<Button variant="ghost" size="sm" data-control="agent" className="max-w-full" aria-label={`Agent: ${agentName(tab.agent)}. Click to switch agent`}>
										<span className="truncate">{agentName(tab.agent)}</span>
										<ChevronDownIcon data-icon="inline-end" />
									</Button>
								}
							/>
						</h1>
					) : (
						<h1 data-slot="welcome-name">{agentName(tab.agent)}</h1>
					)}
				</EmptyTitle>
				{/* A long path is broken where the line ends, not pushed out of it. */}
				{peer ? null : <EmptyDescription className="wrap-anywhere">{info?.description || "One of your agents."}</EmptyDescription>}
			</EmptyHeader>
			<EmptyContent className="max-w-2xl">
				<div className="flex w-full min-w-0 flex-wrap justify-center gap-1.5 empty:hidden">
					{peer ? (
						<Badge variant="outline">
							<span className={cn("size-1.5 rounded-full", peerTarget?.online ? "bg-add" : "bg-muted-foreground/50")} />
							{peerTarget?.online ? "Online" : "Offline"}
						</Badge>
					) : asked === tab.agent ? (
						counts.filter(([, n]) => n > 0).map(([what, n]) => <Badge variant="outline" key={what}><b>{n}</b>{n === 1 ? what : `${what}s`}</Badge>)
					) : (
						<WelcomeBadgesSkeleton count={2} />
					)}
				</div>
				{/* The main agent's says it in a toast (above); another agent's (or a conversation's own model) on its card. */}
				{tabProblem && !problem ? (
					<ModelNotice
						agent={tab.agent}
						model={store.modelOf(tab)}
						problem={tabProblem}
						actionLabel={!tab.model && info?.ownModel && store.agents.some((a) => !a.modelProblem) ? "Use default model" : store.shouldAutoOpenSetup ? undefined : "Model settings…"}
						onSetup={!tab.model && info?.ownModel && store.agents.some((a) => !a.modelProblem) ? () => void store.useDefaultModel(tab.agent) : () => store.openModelSetup(tab.agent)}
					/>
				) : null}
			</EmptyContent>
			{/* The way on to what the card only names: the agent's own page (or Settings > Pair for remote agents). */}
			{peer ? (
				<Button variant="outline" size="sm" data-slot="agent-settings" onClick={() => store.openSettings("pair")}><SettingsIcon data-icon="inline-start" />Manage in Pair</Button>
			) : (
				<Button variant="outline" size="sm" data-slot="agent-settings" onClick={() => store.openSettings("agents", tab.agent)}><SettingsIcon data-icon="inline-start" />Agent settings</Button>
			)}
		</Empty>
	);
}

/** The registry belongs to the window. Closing one split must leave the other splits' marks alone. */
function highlight(name: string, ranges: Range[], priority = 0) {
	if (!ranges.length || !CSS.highlights || typeof Highlight === "undefined") return;
	const mark = CSS.highlights.get(name) ?? new Highlight();
	mark.priority = priority;
	for (const range of ranges) mark.add(range);
	CSS.highlights.set(name, mark);
	return () => {
		for (const range of ranges) mark.delete(range);
		if (!mark.size) CSS.highlights.delete(name);
	};
}

function findRanges(root: HTMLElement | null, query: string): Range[] {
	const ranges: Range[] = [];
	const trimmed = query.trim();
	if (!root || !trimmed) return ranges;
	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const scan = (pattern: RegExp) => {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const match of (node.textContent ?? "").matchAll(pattern)) {
				const range = new Range();
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				ranges.push(range);
				if (ranges.length >= 2000) return;
			}
		}
	};
	// Match on the original text: lowercasing can change the offsets a DOM Range needs.
	scan(new RegExp(escape(trimmed), "giu"));
	// If an exact multi-word phrase spans separate inline elements (e.g. bold/code) or came from FTS5,
	// fall back to matching individual query words so jumping to a hit still highlights it.
	if (!ranges.length) {
		const words = [...new Set(trimmed.split(/\s+/).filter((w) => w.length >= 2))].sort((a, b) => b.length - a.length);
		if (words.length > 1) scan(new RegExp(words.map(escape).join("|"), "giu"));
	}
	return ranges;
}

/**
 * Find in the conversation. The matches are marked with the browser's own highlights, which
 * change nothing in the page: no element is added to what an answer drew.
 */
function FindBar({ root, close, initial }: { root: RefObject<HTMLElement | null>; close: () => void; initial?: string }) {
	const { yieldToFree } = useChatScroll();
	const [query, setQuery] = useState(initial ?? "");
	const [at, setAt] = useState(0);
	const [ranges, setRanges] = useState<Range[]>([]);
	const count = ranges.length;
	useEffect(() => {
		const found = findRanges(root.current, query);
		setRanges(found);
		// The newest match first: what is looked for is usually near the end.
		setAt(Math.max(0, found.length - 1));
		return highlight("pine-find", found);
	}, [root, query]);
	useEffect(() => {
		const r = ranges[at];
		if (!r) return;
		yieldToFree();
		const parent = r.startContainer.parentElement;
		parent?.closest("details:not([open])")?.setAttribute("open", "");
		parent?.scrollIntoView({ block: "center" });
		// A paragraph can be taller than the thread. Centre the matching line in that case.
		const viewport = root.current;
		if (viewport) {
			const line = r.getBoundingClientRect();
			const bounds = viewport.getBoundingClientRect();
			if (line.top < bounds.top || line.bottom > bounds.bottom) viewport.scrollTop += (line.top + line.bottom - bounds.top - bounds.bottom) / 2;
		}
		return highlight("pine-find-at", [r], 1);
	}, [at, ranges, root, yieldToFree]);
	const step = (by: number) => count && setAt((at + by + count) % count);
	return (
		// Reserve the strip above the viewport so neither the first line nor a centred match can sit under Find.
		<div className="flex shrink-0 justify-end px-4 pt-1.5" onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
			<InputGroup data-find="conversation" data-count={query ? count : undefined} className="max-w-104 bg-popover shadow-md">
				<InputGroupAddon>
					<SearchIcon />
				</InputGroupAddon>
				<InputGroupInput
					autoFocus
					className="min-w-0"
					data-field="find"
					aria-label="Find in this conversation"
					placeholder="Find in this conversation"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") step(e.shiftKey ? 1 : -1);
					}}
				/>
				<InputGroupAddon align="inline-end" className="shrink-0">
					{query ? <InputGroupText className="tabular-nums">{count ? `${at + 1} of ${count}` : "nothing"}</InputGroupText> : null}
					<HoverTooltip>
						<TooltipTrigger render={<InputGroupButton size="icon-xs" disabled={!count} onClick={() => step(-1)} aria-label="Earlier" />}><ChevronUpIcon /></TooltipTrigger>
						<TooltipContent>Earlier<Kbd>{shortcut("↩")}</Kbd></TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger render={<InputGroupButton size="icon-xs" disabled={!count} onClick={() => step(1)} aria-label="Later" />}><ChevronDownIcon /></TooltipTrigger>
						<TooltipContent>Later<Kbd>{shortcut("⇧↩")}</Kbd></TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger render={<InputGroupButton size="icon-xs" onClick={close} aria-label="Close" />}><XIcon /></TooltipTrigger>
						<TooltipContent>Close<Kbd>esc</Kbd></TooltipContent>
					</HoverTooltip>
				</InputGroupAddon>
			</InputGroup>
		</div>
	);
}

/** The line above the input: what is going on right now, and the way to stop it. */
export function StatusLine({ tab }: { tab: Tab }) {
	const bg = tab.kind === "chat" ? store.workingBackgrounds(tab.agent, tab.session) : [];
	useTick(1000, tab.busy || tab.isQueued || bg.length > 0);
	// What this conversation was asked. A question of another conversation this tab holds (that one has no
	// tab of its own) is said as waiting there, and never answered from here.
	const waiting = [...tab.approvals.values()].filter((a) => !isPick(a.req) || store.ownAsk(tab, a.req));
	const approval = waiting.find((a) => !isPick(a.req));
	const held = [...tab.approvals.values()].find((a) => isPick(a.req) && !store.ownAsk(tab, a.req));
	const goal = tab.goal?.status === "active" ? tab.goal : undefined;
	const swarm = tab.swarm?.status === "active" ? tab.swarm : undefined;
	const helpers = [...tab.children.values()].filter((c) => c.running).length;
	// Nothing to say, no line: the input sits at the bottom, so the line grows the block upward and the input never moves.
	const line = (icon: ReactNode, text: string, action?: ReactNode, warn?: boolean, state?: string) => (
		<Marker data-line="status" data-state={state} className="min-h-6 gap-1.5 text-xs [&_svg:not([class*='size-'])]:size-3.5">
			{/* A grid centers the dot of Pulse, which would otherwise sit on the text's baseline in the icon's box. */}
			{icon ? <MarkerIcon className={cn("grid size-3.5 place-items-center [&_svg:not([class*='size-'])]:size-3.5", warn && "text-warn")}>{icon}</MarkerIcon> : null}
			<MarkerContent className="min-w-0 flex-1 truncate tabular-nums" title={text}>{text}</MarkerContent>
			{action}
		</Marker>
	);
	if (!tab.busy) {
		if (tab.starting && tab.draftSetup?.loop !== "board-task") {
			const label = tab.draftSetup?.repo && tab.draftSetup.worktree ? "creating worktree" : "starting";
			return line(<Pulse className="size-1.5" />, label, undefined, false, "starting");
		}
		const queued = tab.firstQueued;
		if (queued) {
			const secs = Math.max(0, Math.round((Date.now() - queued.since) / 1000));
			const slots = queued.model ? `${queued.model} (${queued.active}/${queued.max} busy)` : `${queued.active}/${queued.max} busy`;
			const parts = [
				goal ? `goal · round ${goal.round} of ${goal.until}` : "",
				swarm ? `swarm · round ${swarm.round} of ${swarm.until}` : "",
				"queued",
				queuePlace(queued),
				slots,
				clock(secs),
			].filter(Boolean);
			return line(<ClockIcon />, parts.join(" · "), <Button variant="outline" size="xs" data-action="cancel-queued" onClick={() => void store.cancelQueued(tab, queued.task)}>Cancel</Button>, false, "queued");
		}
		if (swarm) return line(<UsersIcon />, `swarm · round ${swarm.round} of ${swarm.until} · ${swarm.checking ? "checking the answer" : "looking at the board"}`, <Button variant="outline" size="xs" data-action="pause" onClick={() => void store.setSwarm(tab, "pause")}>Pause</Button>, false, "swarm");
		if (goal) return line(<TargetIcon />, `goal · round ${goal.round} of ${goal.until} · checking whether it is met`, <Button variant="outline" size="xs" data-action="pause" onClick={() => void store.setGoal(tab, "pause")}>Pause</Button>, false, "goal");
		if (held) return line(<TriangleAlertIcon />, `${agentName(held.req.agent)} has a question for you in another conversation.`, <Button variant="outline" size="xs" data-action="go" onClick={() => void store.goToAsk(held.req)}>Go there</Button>, true, "question-elsewhere");
		if (helpers) {
			const parts = [`${plural(helpers, "sub-task")} running`, speedText(tab.liveSpeed)].filter(Boolean);
			return line(<Pulse className="size-1.5" />, parts.join(" · "), undefined, false, "subtasks");
		}
		if (bg.length) {
			const secs = Math.max(0, Math.round((Date.now() - Math.min(...bg.map((b) => b.started))) / 1000));
			const steps = tab.steps?.items ?? [];
			const at = steps.findIndex((s) => s.status === "in_progress");
			const parts = [
				`${plural(bg.length, "background command")} running`,
				clock(secs),
				at >= 0 ? `step ${at + 1} of ${steps.length}` : "",
			].filter(Boolean);
			return line(<TerminalIcon className="text-add" />, parts.join(" · "), <Button variant="ghost" size="xs" data-action="show" onClick={() => void store.command("code-running")}>Show</Button>, false, "background");
		}
		if (tab.programs.length) return line(<TerminalIcon />, `${plural(tab.programs.length, "program")} still running`, <Button variant="ghost" size="xs" data-action="show" onClick={() => void store.command("code-running")}>Show</Button>, false, "programs");
		return null;
	}
	const startedAt = tab.startedAt || store.workingSince(tab.agent, tab.session) || 0;
	const secs = startedAt > 0 ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : undefined;
	const steps = tab.steps?.items ?? [];
	const at = steps.findIndex((s) => s.status === "in_progress");
	const total = tab.tokens.input + tab.tokens.cached;
	const parts = [
		goal ? `goal · round ${goal.round} of ${goal.until}` : "",
		swarm ? `swarm · round ${swarm.round} of ${swarm.until}` : "",
		waiting.length ? "waiting for you" : tab.thinking ? "thinking" : "working",
		secs !== undefined ? clock(secs) : "",
		at >= 0 ? `step ${at + 1} of ${steps.length}` : "",
		tab.toolCalls ? plural(tab.toolCalls, "tool call") : "",
		helpers ? `${plural(helpers, "sub-task")} running` : "",
		tab.tokens.output ? `${count(total)}↑${tab.tokens.cached ? ` (${Math.round((100 * tab.tokens.cached) / Math.max(1, total))}% cached)` : ""} ${count(tab.tokens.output)}↓` : "",
		speedText(tab.liveSpeed),
	].filter(Boolean);
	return line(<Pulse className="size-1.5" />, parts.join(" · "), tab.dockFolded && approval ? <Button variant="outline" size="xs" data-action="open" onClick={() => store.ask(approval.req.id)}>Show</Button> : null, waiting.length > 0, waiting.length ? "waiting" : tab.thinking ? "thinking" : "working");
}

/** Read-only model and reasoning fact in a task tab footer, matching `ModelEffortPicker` without button affordance. */
function TaskModelFact({ model, thinking }: { model?: string; thinking?: string }) {
	const shortModel = model?.split("/").pop();
	const tip = [model ? `Model: ${model}` : "", thinking ? `Reasoning: ${thinking}` : ""].filter(Boolean).join(" · ");
	const aria = [model ? `Model: ${model}` : "", thinking ? `reasoning: ${thinking}` : ""].filter(Boolean).join(", ");
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<span
						tabIndex={0}
						data-slot="task-model"
						data-value={model ?? ""}
						data-reasoning={thinking ?? ""}
						aria-label={aria}
						className="inline-flex h-6 min-w-0 max-w-56 items-center gap-1 rounded-[min(var(--radius-md),10px)] px-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
					/>
				}
			>
				<ModelIcon model={model} className="size-3 shrink-0" />
				{shortModel ? <span className="min-w-0 truncate font-medium text-foreground">{shortModel}</span> : null}
				{thinking ? <span className="shrink-0">{thinking}</span> : null}
			</TooltipTrigger>
			<TooltipContent side="top">{tip}</TooltipContent>
		</HoverTooltip>
	);
}

/** Bottom bar of a read-only task tab: live status, read-only note, model + reasoning, and Stop while active. */
export function TaskFooter({ tab }: { tab: Tab }) {
	const model = tab.model;
	const thinking = tab.reasoning;
	const active = tab.busy || tab.isQueued;
	const hasRight = Boolean(model || thinking || active);
	return (
		<div className="flex flex-col gap-1">
			<StatusLine tab={tab} />
			<div data-slot="task-footer" className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
				<span className="min-w-44 flex-1 text-muted-foreground">This tab shows the work of one task and is read-only.</span>
				{hasRight ? (
					<div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
						{model || thinking ? <TaskModelFact model={model} thinking={thinking} /> : null}
						{active ? (
							<Button variant="destructive" size="xs" onClick={() => void store.stop(tab)}>
								<SquareIcon data-icon="inline-start" />
								Stop this task
							</Button>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}

/**
 * What lies above a conversation or a task, oldest first: the conversations a branch was made from, one after another; for
 * a task, the conversation it was done for and the task that started it. Each opens with a click.
 */
function above(tab: Tab): Array<{ key: string; label: string; known: boolean; title: string; open: () => void }> {
	const list = store.conversations.get(tab.agent) ?? [];
	const conv = (session: string) => ({ key: `c:${session}`, label: store.titleOf(tab.agent, session), known: store.titleKnown(tab.agent, session), title: `Open the conversation ${session}`, open: () => void store.openTab(tab.agent, session, true, true, undefined, false, true) });
	if (tab.kind === "task") {
		const out = list.some((c) => c.session === tab.session) ? [conv(tab.session)] : [];
		if (tab.parent !== undefined) {
			const parent = tab.parent;
			out.push({ key: `t:${parent}`, label: `task #${parent}`, known: true, title: `Open task #${parent}, which started this one`, open: () => void store.openTask(parent, true) });
		}
		return out;
	}
	if (tab.kind !== "chat") return [];
	// Renames can make a circle of names: each conversation is named once.
	const out: ReturnType<typeof above> = [];
	const seen = new Set([tab.session]);
	for (let from = list.find((c) => c.session === tab.session)?.branch?.from; from && !seen.has(from); from = list.find((c) => c.session === from)?.branch?.from) {
		seen.add(from);
		out.unshift(conv(from));
	}
	return out;
}

/**
 * What a conversation is, in one line at its top, as a path from general to specific: what it
 * branched from and which conversation or task it is; plus steps
 * on the right. Whose it is, its tab says; where it works, the composer footer bar says.
 * Beside the list of agents the title bar and the side bar name it: then only a branch has the path, and a line with
 * nothing on it is not there.
 */
function ConvHead({ tab, firstPrompt, onJumpToFirstPrompt }: { tab: Tab; firstPrompt?: Extract<Item, { t: "user" }>; onJumpToFirstPrompt?: () => void }) {
	useModel(store);
	useModel(tab);
	const peer = tab.kind === "peer-chat";
	const chat = tab.kind === "chat" || peer;
	const peerTarget = peer ? store.peerAgentEntry(tab.agent) : undefined;
	const conv = tab.kind === "chat" ? (store.conversations.get(tab.agent) ?? []).find((c) => c.session === tab.session) : undefined;
	const ancestors = above(tab);
	const titleKnown = !chat || peer || store.titleKnown(tab.agent, tab.session);
	const firstLine = firstPrompt?.text.split(/\r?\n/).find((l) => l.trim())?.trim();
	const title = peer
		? store.titleOf(tab.agent, tab.session)
		: chat && !conv?.name && !conv?.branch?.from && !store.isSetup(tab) && firstLine
			? oneLine(firstLine)
			: chat
				? store.titleOf(tab.agent, tab.session)
				: `task #${tab.task}`;
	const named = chat && !ancestors.length;
	const leadButton = Boolean(!ancestors.length && chat && titleKnown && firstPrompt);
	const pinned = chat && store.pins.has(tab.key);
	const stepItems = tab.steps?.items;
	// Size the path by the room left after the actions, not the window or even the whole pane.
	const depth = ancestors.length;
	const trail = depth === 1 ? "@max-xs/trail:hidden" : depth === 2 ? "@max-lg/trail:hidden" : "hidden";
	const collapsed = depth === 1 ? "@xs/trail:hidden" : depth === 2 ? "@lg/trail:hidden" : undefined;
	return (
		<div data-slot="conversation-head" data-agent={tab.agent} data-session={tab.session} className={cn("@container flex h-10 min-w-0 shrink-0 items-center gap-2 pr-2 text-xs", leadButton ? "pl-2" : "pl-4", named && "justify-end has-[>[data-slot=head-actions]:empty]:hidden")}>
			{named ? null : <Breadcrumb className="@container/trail min-w-0 flex-1">
				<BreadcrumbList className="min-w-0 flex-nowrap text-xs">
					{depth > 0 ? (
						<BreadcrumbItem className={cn("shrink-0", collapsed)}>
							<Popover>
								<PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Conversation path" />}><MoreHorizontalIcon /></PopoverTrigger>
								<PopoverContent align="start" className="max-h-(--available-height) max-w-(--available-width) overflow-y-auto wrap-anywhere">
									{ancestors.map((c) => <BreadcrumbLink key={c.key} render={<button type="button" data-action-row />} className="min-h-6 rounded-md text-left" title={c.title} onClick={c.open}>{c.label}</BreadcrumbLink>)}
									<span aria-current="page">{title}</span>
								</PopoverContent>
							</Popover>
						</BreadcrumbItem>
					) : null}
					{ancestors.map((c) => (
						<Fragment key={c.key}>
							<BreadcrumbItem className={cn("max-w-40 shrink-0", trail)}>
								<BreadcrumbLink render={<button type="button" data-action-row />} className="min-h-6 truncate rounded-md" title={c.title} onClick={c.open}>{c.known ? c.label : <Skeleton data-slot="title-skeleton" className="inline-block h-3 w-24 align-middle" />}</BreadcrumbLink>
							</BreadcrumbItem>
							<BreadcrumbSeparator className={cn("shrink-0", trail)} />
						</Fragment>
					))}
					<BreadcrumbItem className="min-w-0 shrink">
						{!titleKnown ? (
							// Not known yet: a bar in its place, at the line's height, as in the sidebar and the tabs.
							<Skeleton data-slot="title-skeleton" className="h-3 w-28" />
						) : chat && firstPrompt ? (
							<Button
								variant="ghost"
								size="xs"
								data-slot="breadcrumb-page"
								aria-current="page"
								title={title}
								className="min-w-0 max-w-full shrink font-normal text-foreground"
								onClick={onJumpToFirstPrompt}
							>
								<span className="truncate">{title}</span>
								{pinned ? <PinIcon data-icon="inline-end" className="size-3!" /> : null}
							</Button>
						) : (
							<>
								<BreadcrumbPage className="truncate">{title}</BreadcrumbPage>
								{pinned ? <PinIcon className="size-3! shrink-0" /> : null}
							</>
						)}
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>}
			<div data-slot="head-actions" className="flex max-w-2/3 shrink-0 items-center gap-1">
				{stepItems?.length ? <StepsCapsule items={stepItems} live={store.isWorking(tab) || (tab.kind === "chat" && store.hasWorkingBackground(tab.agent, tab.session))} /> : null}
				{peer ? (
					<Button variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground" onClick={() => store.openSettings("pair")} title="Manage in Settings > Pair">
						<span className={cn("size-1.5 rounded-full", peerTarget?.online ? "bg-add" : "bg-muted-foreground/50")} />
						<span>{peerTarget?.online ? "Online" : "Offline"}</span>
					</Button>
				) : chat ? (
					<>
						<ConversationShareControl agent={tab.agent} session={tab.session} />
					</>
				) : null}
				{/* A conversation has it beside its mode, under the composer; a task has no composer. */}
				{tab.kind === "task" ? <ContextUsage tab={tab} /> : null}
			</div>
		</div>
	);
}

/**
 * A conversation that has not loaded yet: its shape, the owner's bubble on the right, a trace line
 * and the lines of an answer, from stock Skeleton blocks in the column the conversation is drawn in.
 */
export function ConversationSkeleton() {
	return (
		<div data-slot="conversation-skeleton" aria-busy className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3.5 overflow-hidden px-7 pt-7 pb-2">
			<OwnerTurn skeleton />
			<div className="flex items-center gap-2">
				<Skeleton className="size-3 rounded-full" />
				<Skeleton className="h-3 w-40" />
			</div>
			<div className="flex flex-col gap-2">
				<Skeleton className="h-4 w-full" />
				<Skeleton className="h-4 w-11/12" />
				<Skeleton className="h-4 w-2/3" />
			</div>
		</div>
	);
}

/** The owner's last message, the one the daemon can take back: typed here, elsewhere, or found in the history. */
function lastOwnerMessage(items: Item[]): number {
	for (let i = items.length - 1; i >= 0; i--) {
		const it = items[i];
		if (it.t === "user" && (!it.from || it.from === "elsewhere")) return i;
	}
	return -1;
}

function selectionSource(root: HTMLElement | null, range?: Range): QuoteSource | undefined {
	const sel = window.getSelection();
	const active = range ?? (sel?.rangeCount ? sel.getRangeAt(0) : undefined);
	if (!root || !active) return undefined;
	const node = active.startContainer;
	const el = node instanceof Element ? node : node.parentElement;
	if (!el || !root.contains(el)) return undefined;
	const msg = el.closest<HTMLElement>("[data-quote-task]");
	if (msg) {
		const task = Number(msg.dataset.quoteTask);
		const part = msg.dataset.quotePart;
		return Number.isSafeInteger(task) && isQuotePart(part) ? { task, part } : undefined;
	}
	const place = el.closest<HTMLElement>("[data-quote-source]")?.dataset.quoteSource;
	return place === "letter" || place === "welcome" ? place : undefined;
}

function quoteTarget(root: HTMLElement | null | undefined, source: QuoteSource): HTMLElement | null | undefined {
	return root?.querySelector<HTMLElement>(typeof source === "string" ? `[data-quote-source="${source}"]` : `[data-quote-task="${source.task}"][data-quote-part="${source.part}"]`);
}

/**
 * The row gone to, lit for a moment once the scroll has brought it in: a fade of the primary color, played by
 * the browser on the element (the tests find it among its animations), with nothing added to the page.
 */
function flash(el: HTMLElement) {
	el.animate(
		[
			{ borderRadius: "0.75rem", backgroundColor: "color-mix(in oklab, var(--primary) 12%, transparent)", boxShadow: "inset 0 0 0 2px color-mix(in oklab, var(--primary) 45%, transparent)" },
			{ borderRadius: "0.75rem", backgroundColor: "transparent", boxShadow: "inset 0 0 0 2px transparent" },
		],
		{ duration: 1500, delay: 250, easing: "ease-out", fill: "backwards" },
	);
}

function QuoteJump({ tab, root }: { tab: Tab; root: RefObject<HTMLElement | null> }) {
	const { scrollToMessage, scrollToStart } = useChatScroll();
	const go = () => {
		const want = store.pendingQuote;
		if (!want || want.key !== tab.key || store.active !== tab) return;
		store.pendingQuote = undefined;
		const el = quoteTarget(root.current, want.source);
		if (!el) return store.flash("That message is no longer in this conversation.", "muted");
		const row = typeof want.source === "string" ? undefined : el.closest<HTMLElement>("[data-message-id]");
		if (row?.dataset.messageId) scrollToMessage(row.dataset.messageId, { align: "center", behavior: "smooth" });
		else scrollToStart({ behavior: "smooth" });
		flash(row ?? el);
	};
	useSignal("show-quote", go);
	useEffect(() => {
		if (store.pendingQuote?.key !== tab.key) return;
		const frame = requestAnimationFrame(go);
		return () => cancelAnimationFrame(frame);
	}, []);
	return null;
}

/**
 * Bridges conversation turn transitions into `ChatScrollProvider`:
 * - When the owner sends a new message, anchors it near the top (`"top"`) or follows at the end (`"follow"`).
 * - Whenever `Checkpoint` mounts/unmounts above the last owner message, reconciles synchronously before
 *   paint so an anchored turn stays pixel-locked with zero jump.
 */
function ChatScrollSync({ sent, mode, checkpoint }: { sent?: number; mode: "top" | "follow"; checkpoint: number }) {
	const { onOwnerSend, reconcile } = useChatScroll();
	const handledRef = useRef<number | undefined>(undefined);
	useLayoutEffect(() => {
		if (sent !== undefined && sent !== handledRef.current) {
			handledRef.current = sent;
			onOwnerSend(String(sent), mode);
		}
	}, [sent, mode, onOwnerSend]);
	useLayoutEffect(() => {
		reconcile();
	}, [checkpoint, reconcile]);
	return null;
}

function PromptJump({ targetId, ready, root, done }: { targetId?: number; ready: boolean; root: RefObject<HTMLElement | null>; done: () => void }) {
	const { scrollToMessage, scrollToStart } = useChatScroll();
	useEffect(() => {
		if (targetId === undefined || !ready) return;
		done();
		const id = String(targetId);
		if (!scrollToMessage(id, { align: "start", behavior: "smooth" })) {
			scrollToStart({ behavior: "smooth" });
		}
		const el = root.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
		if (el) flash(el);
	}, [targetId, ready, root, done, scrollToMessage, scrollToStart]);
	return null;
}

/** Wires `StickyUserTurn` into `ChatScrollProvider` + live transcript chips/lightbox actions. */
function StickyUserOverlay({
	anchorId,
	item,
	tab,
	root,
	status,
}: {
	anchorId: number;
	item: Extract<Item, { t: "user" }>;
	tab: Tab;
	root: RefObject<HTMLElement | null>;
	status?: StickyUserStatus;
}) {
	const { scrollToMessage } = useChatScroll();
	const primary = useAgentPrimary(tab.agent);
	const onJump = () => {
		const id = String(anchorId);
		scrollToMessage(id, { align: "start", behavior: "smooth" });
		const el = root.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
		if (el) flash(el);
	};
	const where = { agent: tab.agent, session: tab.kind === "chat" ? tab.session : undefined };
	const onQuote = tab.kind === "chat" || tab.kind === "peer-chat" ? (q: SentQuote) => q.source && store.showQuote(tab.key, q.source) : undefined;
	const onOpenDesignChip = tab.kind === "chat" ? (chip: SentDesignChip) => store.focusDesignTarget(tab, { workspace: chip.workspace, scope: chip.scope, file: chip.file || undefined, nodeId: chip.nodeId, selector: chip.selector, lines: chip.lines, source: chip.source }) : undefined;
	const hasRichDetails = Boolean(status || item.images?.length || item.files?.length || item.references?.length || item.designChips?.length || item.quotes?.length);
	return (
		<LightboxGroupProvider groupId={`sticky:${anchorId}`}>
			<StickyUserTurn
				style={primary}
				text={item.text}
				images={item.images}
				files={item.files}
				references={item.references}
				quotes={item.quotes}
				status={status}
				where={where}
				details={
					hasRichDetails ? (
						<OwnerTurnDetails
							compact
							text={item.text}
							files={item.files}
							images={item.images}
							references={item.references}
							onOpenReference={(r) => void store.openTab(r.agent, r.session, true, true, undefined, false, true)}
							designChips={item.designChips}
							onOpenDesignChip={onOpenDesignChip}
							quotes={item.quotes}
							onQuote={onQuote}
							where={where}
						/>
					) : undefined
				}
				onJump={onJump}
			/>
		</LightboxGroupProvider>
	);
}

/** Quiet worktree/repo nudge strip above the composer. */
function WorktreeNudgeSlot({ tab }: { tab: Tab }) {
	useModel(tab);
	if (tab.kind !== "chat" || tab.folder || tab.worktree || tab.draftSetup) return null;
	const candidates = tab.nudge?.candidates;
	if (!candidates?.length) return null;
	return (
		<WorktreeNudgeBar
			candidates={candidates}
			busy={tab.busy}
			onAttach={(path) => void store.adoptWorktree(tab, path)}
			onDismiss={(paths) => void store.dismissNudge(tab, paths)}
			onOpenFolderMenu={() => store.ask_("open-folder-menu")}
		/>
	);
}

/** One-time contextual opt-in strip for mobile E2E push notifications and Live Updates / Live Activities. */
function PushPrimerSlot() {
	useModel(store);
	if (!store.showPushPrimer || !store.pushStatus) return null;
	return (
		<PushPrimerBar
			platform={store.pushStatus.platform}
			busy={store.pushPrimerBusy}
			onEnable={() => void store.enablePushFromPrimer()}
			onDismiss={() => store.dismissPushPrimer()}
		/>
	);
}

/** One-time contextual strip suggesting Supertonic 3 when Read Aloud starts on System TTS with no neural pack installed. */
function VoiceModelPrimerSlot({ tab }: { tab: Tab }) {
	useModel(store);
	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	const [status, setStatus] = useState<VoiceModelsState | undefined>();
	const [localError, setLocalError] = useState<string | undefined>();

	const supported = supportsSpeech(store.platform) && typeof bridge.voiceModelsStatus === "function";
	const activeOnTab = snap.continuousTab?.key === tab.key;
	const watch = supported && activeOnTab && !store.voiceModelPrimerDismissed;

	useEffect(() => {
		if (!watch) return;
		let live = true;
		void bridge.voiceModelsStatus?.()
			.then((next) => {
				if (live && next) setStatus(next);
			})
			.catch(() => {});
		const off = bridge.onVoiceModels?.((next) => {
			if (live) {
				setStatus(next);
				setLocalError(undefined);
			}
		});
		return () => {
			live = false;
			off?.();
		};
	}, [watch]);

	if (!watch || !status) return null;
	if (status.active !== "system") return null;
	if (status.models.some((m) => m.status === "installed")) return null;
	const recommended = status.models.find((m) => m.id === "supertonic-3") ?? status.models[0];
	if (!recommended) return null;

	const downloading = recommended.status === "downloading";
	const sizeMb = Math.max(1, Math.round(recommended.sizeBytes / (1024 * 1024)));
	const error = localError ?? (recommended.status === "error" ? recommended.error : undefined);

	return (
		<VoiceModelPrimerBar
			packName={recommended.name.replace(/\s*\([^)]*\)\s*$/, "")}
			sizeLabel={`${sizeMb} MB`}
			downloading={downloading}
			progress={recommended.progress ?? 0}
			error={error}
			onDownload={() => {
				setLocalError(undefined);
				void bridge.voiceModelDownload?.(recommended.id)
					?.then((next) => {
						if (next) setStatus(next);
					})
					.catch((e) => setLocalError(e instanceof Error ? e.message : String(e)));
			}}
			onCancel={() => {
				void bridge.voiceModelCancel?.(recommended.id)
					?.then((next) => {
						if (next) setStatus(next);
					})
					.catch(() => {});
			}}
			onDismiss={() => store.dismissVoiceModelPrimer()}
		/>
	);
}

/** One-time contextual strip suggesting "Hey Pine" wake word after using dictation while wake word is off and uninstalled. */
function WakeWordPrimerSlot({ tab }: { tab: Tab }) {
	useModel(store);
	const [status, setStatus] = useState<WakeWordState | undefined>();
	const [busy, setBusy] = useState(false);
	const [startedHere, setStartedHere] = useState(false);
	const [localError, setLocalError] = useState<string | undefined>();

	const supported = supportsSpeech(store.platform) && typeof bridge.wakeWordStatus === "function";
	const activeOnTab = store.wakeWordPrimerTabKey === tab.key;
	const watch = supported && activeOnTab && !store.wakeWordPrimerDismissed;

	useEffect(() => {
		if (!watch) return;
		let live = true;
		void bridge.wakeWordStatus?.()
			.then((next) => {
				if (live && next) setStatus(next);
			})
			.catch(() => {});
		const off = bridge.onWakeWord?.((next) => {
			if (live) {
				setStatus(next);
				setLocalError(undefined);
			}
		});
		return () => {
			live = false;
			off?.();
		};
	}, [watch]);

	useEffect(() => {
		if (!startedHere || !status) return;
		if (status.enabled && status.modelStatus === "installed" && (status.state === "listening" || status.state === "paused")) {
			const phraseLabel = status.phrase === "pine" ? "Pine" : "Hey Pine";
			store.dismissWakeWordPrimer();
			store.flash(`Wake word enabled — say "${phraseLabel}" anytime while Pine is open.`);
		}
	}, [startedHere, status]);

	if (!watch || !status || !status.supported) return null;
	const downloading = status.modelStatus === "downloading";
	if (!downloading) {
		if (status.enabled && status.state !== "starting" && !(startedHere && status.state === "error")) return null;
		if (!status.enabled && status.modelStatus === "installed") return null;
	}

	const phraseLabel = status.phrase === "pine" ? "Pine" : "Hey Pine";
	const sizeMb = Math.max(1, Math.round(status.modelSizeBytes / (1024 * 1024)));
	const error = localError ?? (status.modelStatus === "error" || status.state === "error" ? status.error : undefined);

	return (
		<WakeWordPrimerBar
			phraseLabel={phraseLabel}
			sizeLabel={`${sizeMb} MB`}
			downloading={downloading}
			starting={!downloading && (busy || status.state === "starting")}
			progress={status.progress ?? 0}
			error={error}
			onEnable={() => {
				setLocalError(undefined);
				setStartedHere(true);
				setBusy(true);
				void Promise.resolve(bridge.wakeWordSetEnabled?.(true))
					.then((next) => {
						if (next) setStatus(next);
					})
					.catch((e) => setLocalError(e instanceof Error ? e.message : String(e)))
					.finally(() => setBusy(false));
			}}
			onCancel={() => {
				setStartedHere(false);
				void bridge.wakeWordCancelDownload?.()
					?.then((next) => {
						if (next) setStatus(next);
					})
					.catch(() => {});
			}}
			onDismiss={() => store.dismissWakeWordPrimer()}
		/>
	);
}

/**
 * The column of the transcript, and the size of what is said in it, set once here: messages and the owner's
 * bubbles read at the reading size (text-read, with its relaxed line height), larger than the stock parts' text-sm, which the lines of
 * work, the notes and the requests keep. The stock Message and Bubble Content set their own size, so it is
 * said to them by their slot. Reserve 76px for the top fade, one line of text, the gap and the
 * action row. Use the rest for bottom padding, up to 48px.
 */
const TRANSCRIPT = "mx-auto max-w-3xl px-7 pt-7 pb-[min(3rem,100cqh-4.75rem)] [&_[data-slot=bubble-content]]:text-read [&_[data-slot=message]]:text-read";

export function Conversation({ tab }: { tab: Tab }) {
	useModel(tab);
	// It opens by a key, and by itself when the conversation was found by words that are in it.
	const take = () => (store.pendingFind?.key === tab.key ? store.pendingFind.query : undefined);
	const [finding, setFinding] = useState(() => take() !== undefined);
	const [looked, setLooked] = useState(() => {
		const q = take();
		if (q !== undefined) store.pendingFind = undefined;
		return q;
	});
	useSignal("find", () => {
		if (store.active !== tab) return;
		const q = take();
		if (q !== undefined) (store.pendingFind = undefined), setLooked(q);
		setFinding(true);
	});
	// The words are marked once what was said is on the page.
	const loaded = tab.loaded;
	const scroller = useRef<HTMLDivElement>(null);
	const dock = useRef<HTMLDivElement>(null);
	// A new request can push an already focused editor below the fold. Leave the request in view
	// until the owner asks for the editor or resumes typing (neither fires another focus event).
	const revealDraft = () => {
		const editor = document.activeElement;
		if (editor instanceof HTMLTextAreaElement && dock.current?.hasAttribute("data-overflow-y-end") && dock.current.contains(editor)) {
			editor.scrollIntoView({ block: "nearest" });
		}
	};
	useSignal("focus-input", revealDraft);
	const touch = useMediaQuery("(pointer: coarse)");
	const [selected, unselect] = useTextSelection(scroller, { keepOnScroll: touch });
	const source = selected ? selectionSource(scroller.current, selected.range) : undefined;
	const quote = (reply: boolean) => {
		if (!selected) return;
		addQuote(tab, selected.text, source, reply);
		window.getSelection()?.removeAllRanges();
		unselect();
	};
	const streaming = Boolean(source && typeof source !== "string" && source.part === "answer" && tab.items.some((it) => it.t === "answer" && it.task === source.task && it.live));
	const peer = tab.kind === "peer-chat";
	const chat = tab.kind === "chat" || peer;
	// Only what stands in a message is pinned: that is what the pin goes back to.
	const pinnable = !peer && source && typeof source !== "string" && source.part !== "questions" ? { task: source.task, part: source.part } : undefined;
	const pinSelection = () => {
		if (!selected || !pinnable) return;
		void store.pinMessage(tab, pinnable.task, pinnable.part, selected.text.trim(), true).then((ok) => ok && store.flash("Pinned the selected text.", "good"));
		window.getSelection()?.removeAllRanges();
		unselect();
	};
	const selectionActions = selected && chat ? (
		<>
			<SelectionToolbarButton icon={QuoteIcon} label="Quote" data-action="quote" onClick={() => quote(false)} />
			<SelectionToolbarButton icon={ReplyIcon} label="Reply" data-action="reply" hint="Quote the selected text and reply to it" onClick={() => quote(true)} />
			{pinnable ? <SelectionToolbarButton icon={PinIcon} label="Pin" data-action="pin" onClick={pinSelection} /> : null}
		</>
	) : null;
	// Where the conversation goes when the owner sends a message: the agent's `scroll`, "top" when it says
	// nothing (Settings > the agent > When you send a message). Read when the message comes, which renders this.
	const scroll = store.sidebarAgent(tab.agent)?.scroll ?? "top";
	// Track which items were already present when this view opened (or when the scroll mode changed) so only
	// newly sent owner messages trigger an anchor/follow glide.
	const before = useRef<Set<number> | undefined>(undefined);
	const scrolled = useRef(scroll);
	if (loaded && (!before.current || scrolled.current !== scroll)) {
		before.current = new Set(tab.items.map((item) => item.id));
	}
	scrolled.current = scroll;
	const openQTask = chat ? store.openQuestions(tab)?.task : undefined;
	const { answers: qAnswers, absorbedInto } = resolveQuestionAnswers(tab.items, tab, openQTask);
	const silentEvents = resolveSilentEventGroups(tab.items, tab.running);
	const owner = lastOwnerMessage(tab.items);
	const ownerAnchor = owner >= 0 ? (absorbedInto.get(owner) ?? owner) : -1;
	// The owner's last message that can be taken back: the one ⇧⌘Z takes back, whose tooltip says so.
	const lastOwner = tab.items.findLast((it) => it.t === "user" && it.task !== undefined)?.id;
	const lastAnswerId = tab.items.findLast((it) => it.t === "answer" && !it.live)?.id;
	const sent = owner >= 0 && before.current && !before.current.has(tab.items[owner].id) ? tab.items[ownerAnchor].id : undefined;
	const initialScroll = useRef<number | undefined>(undefined);
	if (loaded && initialScroll.current === undefined) initialScroll.current = chat ? store.scrollOf(`chat:${tab.key}`) : 0;
	const savedScroll = initialScroll.current ?? 0;
	const hasPendingJump = store.pendingQuote?.key === tab.key || store.pendingFind?.key === tab.key || finding;
	const setupTab = store.isSetup(tab);
	const above = store.cardAbove(tab);
	// What the card above the composer tells the composer (`HostedCard`): one for this view of the conversation.
	const [slot] = useState(() => new ComposerCardSlot());
	// The wavy line before the owner's last message, always shown, so that taking it back is in view without a
	// hover; any earlier message is gone back to from its own actions.
	const checkpointIsAnswer = owner >= 0 && absorbedInto.has(owner);
	const checkpoint = !peer && chat && !tab.busy && !tab.starting ? (checkpointIsAnswer && ownerAnchor < owner - 1 ? owner : ownerAnchor) : -1;
	// Only chunk massive transcripts (200+ items) when opening at the bottom; typical threads render in one pass with zero prepend shift.
	const wantAll = hasPendingJump || savedScroll > 0;
	const [shownCount, setShownCount] = useState(() => (wantAll || tab.items.length <= 200 ? Infinity : 120));
	if (wantAll && shownCount !== Infinity) setShownCount(Infinity);
	useSignal("show-quote", () => { if (store.active === tab) setShownCount(Infinity); });
	useEffect(() => {
		if (!loaded || shownCount >= tab.items.length) return;
		const id = window.requestAnimationFrame(() => {
			setShownCount((n) => (n + 120 >= tab.items.length ? Infinity : n + 120));
		});
		return () => window.cancelAnimationFrame(id);
	}, [loaded, shownCount, tab.items.length]);
	const rawStart = shownCount >= tab.items.length ? 0 : Math.max(0, tab.items.length - shownCount);
	// Never split an absorbed user reply from the questions card it fused into, or a folded silent event group.
	let visibleStart = rawStart;
	if (visibleStart > 0) {
		for (const [ansIdx, qIdx] of absorbedInto) {
			if (ansIdx >= visibleStart && qIdx < visibleStart) visibleStart = qIdx;
		}
		for (const [idx, anchor] of silentEvents.absorbedInto) {
			if (idx >= visibleStart && anchor < visibleStart) visibleStart = anchor;
		}
	}
	const visibleItems = visibleStart === 0 ? tab.items : tab.items.slice(visibleStart);
	// Anchor the inline computer preview card right after the latest computer-use work block so the assistant's reply streams below it without pushing the card down.
	const showComputerPreview = Boolean(chat && !tab.computerPreviewHidden && (tab.computerUse || tab.computerPreviewApp));
	let computerPreviewAfter = -1;
	if (showComputerPreview) {
		for (let idx = visibleItems.length - 1; idx >= 0; idx--) {
			const it = visibleItems[idx];
			if (it.t === "work" && it.parts.some((p) => p.p === "tool" && COMPUTER_USE_TOOL.test(p.tool))) {
				computerPreviewAfter = idx;
				break;
			}
		}
	}
	// Latest turn's touched Design frames render as an inline preview card / adaptive Bento, mirroring ComputerPreviewSlot.
	const designPreview = chat ? selectLatestDesignPreview(visibleItems, tab) : undefined;
	const firstPrompt = chat ? tab.items.find((it): it is Extract<Item, { t: "user" }> => it.t === "user") : undefined;
	const lastOwnerItem = chat && !checkpointIsAnswer && owner >= 0 ? (tab.items[owner] as Extract<Item, { t: "user" }>) : undefined;
	const stickyConv = chat ? (store.conversations.get(tab.agent) ?? []).find((c) => c.session === tab.session) : undefined;
	const convHeadShowsPrompt = Boolean(chat && !stickyConv?.name && !stickyConv?.branch?.from && !setupTab && firstPrompt?.text?.split(/\r?\n/).some((l) => l.trim()));
	const stickyStatus: StickyUserStatus | undefined = lastOwnerItem?.steer
		? lastOwnerItem.steer.read
			? "read"
			: "steered"
		: lastOwnerItem && (typeof lastOwnerItem.waits === "number" || (lastOwnerItem.task !== undefined && tab.queued.has(lastOwnerItem.task)))
			? "queued"
			: undefined;
	const showStickyUser = Boolean(
		lastOwnerItem &&
			owner >= visibleStart &&
			shouldShowStickyUserTurn({
				text: lastOwnerItem.text,
				images: lastOwnerItem.images,
				files: lastOwnerItem.files,
				references: lastOwnerItem.references,
				quotes: lastOwnerItem.quotes,
				status: stickyStatus,
				isFirstPrompt: lastOwnerItem.id === firstPrompt?.id,
				convHeadShowsPrompt,
			}),
	);
	const [jumpPromptId, setJumpPromptId] = useState<number | undefined>();
	const [fileDrop, setFileDrop] = useState<DropKind>(false);
	useEffect(() => {
		setFileDrop(false);
	}, [tab.id, chat]);
	useEffect(() => {
		if (!fileDrop) return;
		const clear = () => setFileDrop(false);
		window.addEventListener("drop", clear);
		window.addEventListener("dragend", clear);
		return () => (window.removeEventListener("drop", clear), window.removeEventListener("dragend", clear));
	}, [fileDrop]);
	const isRoom = Boolean(
		chat &&
			!tab.isDraft &&
			(store.hasChatGuests(tab.agent, tab.session) ||
				tab.items.some(
					(it) =>
						it.t === "guest" ||
						(it.t === "join" && (it.participant.kind === "remote-agent" || it.participant.role !== "viewer")) ||
						(it.t === "answer" && it.responder?.kind === "remote-agent"),
				)),
	);
	const latestRoomTaskId = (() => {
		if (!isRoom) return 0;
		let maxId = 0;
		for (const it of tab.items) {
			const tid = "task" in it && typeof it.task === "number" ? it.task : 0;
			if (tid > maxId) maxId = tid;
		}
		return maxId;
	})();
	useEffect(() => {
		if (!isRoom || store.active !== tab || latestRoomTaskId <= 0) return;
		store.sendHostSeen(tab.agent, tab.session, latestRoomTaskId);
	}, [isRoom, tab, tab.agent, tab.session, latestRoomTaskId, store.active]);
	const guestSeenStates = isRoom ? store.seenInRoom(tab.key).filter((x) => Boolean(x.grantId)) : [];
	const lastOwnerTaskId = lastOwnerItem?.task;
	const lastOwnerSeenReceipt =
		isRoom && lastOwnerTaskId !== undefined
			? {
					seenBy: guestSeenStates.filter((x) => x.taskId >= lastOwnerTaskId).map((x) => x.who),
				}
			: undefined;
	const jumpToFirstPrompt = firstPrompt && loaded ? () => {
		setShownCount(Infinity);
		setJumpPromptId(firstPrompt.id);
	} : undefined;
	const kind = useBackgroundKind(tab.agent);
	const backgroundKind = chat ? kind : undefined;
	const promoteIfAction = (target: EventTarget | null) => {
		if (!tab.preview || !(target instanceof Element)) return;
		if (target.closest("[data-slot='message-scroller-button']")) return;
		if (target.closest("button, a, input, textarea, select, summary, [role='button'], [role='combobox'], [role='menuitem'], [role='switch'], [role='checkbox'], [role='radio'], [role='tab'], [data-slot='composer'], [data-slot='composer-area'], [data-slot='composer-dock-overlay']")) {
			store.keepTab(tab);
		}
	};
	return (
		<div
			data-slot="conversation"
			data-agent={tab.agent}
			data-background={backgroundKind}
			data-drop={fileDrop || undefined}
			className="relative isolate flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background text-sm data-drop:ring-2 data-drop:ring-info/50 data-drop:ring-inset"
			onPointerDownCapture={(e) => promoteIfAction(e.target)}
			onClickCapture={(e) => promoteIfAction(e.target)}
			onDragOver={chat ? (e) => {
				const row = tab.kind === "chat" ? carried(e) : undefined;
				if (!row && !isFileDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = "copy";
				setFileDrop(!row ? "file" : row.session === undefined ? "agent" : "reference");
			} : undefined}
			onDragLeave={chat ? (e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrop(false);
			} : undefined}
			onDrop={chat ? (e) => {
				const row = tab.kind === "chat" ? carried(e) : undefined;
				if (row) {
					e.preventDefault();
					e.stopPropagation();
					setFileDrop(false);
					store.front(tab.item);
					takeRow(tab, row);
					return;
				}
				if (!isFileDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				setFileDrop(false);
				void dropFiles(tab, e.dataTransfer).then((handled) => {
					if (!handled) return;
					store.front(tab.item);
					store.ask_("focus-input");
				});
			} : undefined}
		>
			{chat ? <ChatBackground agent={tab.agent} /> : null}
			<ConvHead tab={tab} firstPrompt={firstPrompt} onJumpToFirstPrompt={jumpToFirstPrompt} />
			{selected && chat && !touch ? <SelectionToolbar rect={selected.rect}>{selectionActions}</SelectionToolbar> : null}
			{!loaded ? (
				<ConversationSkeleton />
			) : (
				// O(1) chat scroller: follows live tokens in "follow" mode, pins sent messages with a shrinking spacer
				// in "top" mode, yields immediately on user scroll, and restores saved scroll offsets with zero flash.
				<ChatScrollProvider
					autoScroll
					defaultScrollPosition={savedScroll > 0 && !hasPendingJump ? "start" : "end"}
					initialScrollTop={hasPendingJump ? 0 : savedScroll}
					onScrollPosition={chat ? (offset) => store.setScroll(`chat:${tab.key}`, offset) : undefined}
				>
					{finding ? <FindBar key={looked ?? ""} initial={looked} root={scroller} close={() => (setFinding(false), setLooked(undefined))} /> : null}
					<QuoteJump tab={tab} root={scroller} />
					<ChatScrollSync sent={sent} mode={scroll} checkpoint={checkpoint} />
					<PromptJump targetId={jumpPromptId} ready={visibleStart === 0} root={scroller} done={() => setJumpPromptId(undefined)} />
					{/* However short the pane, the thread keeps comfortable room above a card (`COMPOSER_QUESTION_CARD_SCROLL`). */}
					<LightboxGalleryProvider>
					<ChatScrollArea data-dock-overlay={above ? "" : undefined} className={cn("@container-size flex-1", above ? "min-h-[min(12.5rem,44dvh)]" : "min-h-24")}>
						<ChatScrollViewport ref={scroller}>
							{/* The column of the conversation, under the head and above the input. */}
							<ChatScrollContent className={TRANSCRIPT} aria-busy={tab.busy || tab.starting}>
								{/* The main agent's main conversation begins with pine's welcome, above everything said in it: under the agent while nothing was said yet. */}
								{chat && tab.session === "main" && store.agent(tab.agent)?.main ? (
									<>
										{!tab.items.length ? (
											<ChatScrollItem>
												<Welcome tab={tab} />
											</ChatScrollItem>
										) : null}
										<ChatScrollItem data-quote-source="letter">
											<Letter tab={tab} />
										</ChatScrollItem>
									</>
								) : null}
								{/* "Onboarding" begins with pine's own steps, above everything said in it. */}
								{setupTab ? (
									<ChatScrollItem>
										<SetupScript tab={tab} />
									</ChatScrollItem>
								) : null}
								{!tab.items.length && chat ? (
									store.agent(tab.agent)?.main && tab.session === "main" ? null : (
										// "Onboarding" has its agent above pine's steps, as main has it above its letter.
										<ChatScrollItem className={setupTab ? "order-first" : "my-auto"}>
											<Welcome tab={tab} />
										</ChatScrollItem>
									)
								) : (
									visibleItems.map((item, idx) => {
										const i = visibleStart + idx;
										if (silentEvents.absorbedInto.has(i)) return null;
										if (absorbedInto.has(i)) {
											return i === checkpoint ? (
												<ChatScrollItem key={item.id}>
													<Checkpoint tab={tab} answer={checkpointIsAnswer} />
												</ChatScrollItem>
											) : null;
										}
										const silentGroup = item.t === "event" ? silentEvents.groups.get(item.id) : undefined;
										const isLive = (item.t === "answer" && item.live) || (item.t === "work" && !item.done) || (item.t === "btw" && item.live) || Boolean(silentGroup?.running);
										const openQ = item.t === "questions" && item.task === openQTask;
										const match = item.t === "questions" ? qAnswers.get(item.id) : undefined;
										const isLast = (match?.absorbed ? match.answer.id : item.id) === lastOwner;
										return (
											<Fragment key={item.id}>
												{i === checkpoint ? (
													<ChatScrollItem>
														<Checkpoint tab={tab} answer={checkpointIsAnswer} />
													</ChatScrollItem>
												) : null}
												<TranscriptRow
													item={item}
													v={item.v}
													tab={tab}
													live={isLive}
													last={isLast}
													lastAnswer={item.t === "answer" && !item.live && item.id === lastAnswerId}
													stickyAnchor={showStickyUser && i === owner}
													openQuestions={openQ}
													answer={match?.answer}
													answerV={match?.answer.v}
													absorbed={match?.absorbed}
													isRoom={isRoom}
													seenReceipt={isLast && item.t === "user" ? lastOwnerSeenReceipt : undefined}
													silentGroup={silentGroup}
													silentGroupSig={silentGroup?.sig}
													hideDesignFrameChips={Boolean(
														designPreview &&
														item.t === "answer" &&
														(designPreview.answerId !== undefined ? item.id === designPreview.answerId : item.task === designPreview.task),
													)}
												/>
												{showComputerPreview && idx === computerPreviewAfter ? (
													<ChatScrollItem key="computer-preview">
														<ComputerPreviewSlot tab={tab} />
													</ChatScrollItem>
												) : null}
												{designPreview && idx === designPreview.anchorAfterIndex ? (
													<ChatScrollItem key="design-preview">
														<DesignPreviewSlot tab={tab} preview={designPreview} />
													</ChatScrollItem>
												) : null}
											</Fragment>
										);
									})
								)}
								{showComputerPreview && computerPreviewAfter === -1 ? (
									<ChatScrollItem key="computer-preview">
										<ComputerPreviewSlot tab={tab} />
									</ChatScrollItem>
								) : null}
								{designPreview && designPreview.anchorAfterIndex === -1 ? (
									<ChatScrollItem key="design-preview">
										<DesignPreviewSlot tab={tab} preview={designPreview} />
									</ChatScrollItem>
								) : null}
							</ChatScrollContent>
						</ChatScrollViewport>
						{showStickyUser && lastOwnerItem ? (
							<StickyUserOverlay
								key={lastOwnerItem.id}
								anchorId={lastOwnerItem.id}
								item={lastOwnerItem}
								tab={tab}
								root={scroller}
								status={stickyStatus}
							/>
						) : null}
						<div
							data-slot="chat-scroll-button-offset"
							className="pointer-events-none absolute inset-0 z-30 [&_[data-slot=message-scroller-button][data-active=true]]:pointer-events-auto"
						>
							<ChatScrollButton />
						</div>
						{above ? (
							<div data-slot="composer-dock-overlay" className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pb-px">
								<div className="mx-auto w-full max-w-200 px-4">
									<QuestionCardHost.Provider value={slot}>
										{above === "dock" ? (
											<ComposerDock tab={tab} scroller={scroller} />
										) : (
											<ComposerDockShell
												scroller={scroller}
												resetKey={`${tab.key}:setup`}
												label="Setup"
												summary={<span className="min-w-0 flex-1 truncate font-medium text-foreground">Continue setup</span>}
												toggleLabel={{ collapse: "Hide setup", expand: "Show setup" }}
												stackCount={1}
											>
												<SetupCard tab={tab} />
											</ComposerDockShell>
										)}
									</QuestionCardHost.Provider>
								</div>
							</div>
						) : null}
					</ChatScrollArea>
					</LightboxGalleryProvider>
				</ChatScrollProvider>
			)}
			{/* Let the whole stack scroll once the thread reaches its minimum, rather than squeezing the request or hiding Send. */}
			<ScrollArea ref={dock} onInput={revealDraft} className="flex min-h-0 flex-col">
				<ScrollContent
					className={cn(
						"relative mx-auto flex w-full max-w-200 flex-col gap-2 px-4 pb-2 [&_[data-slot=composer]_textarea:not([data-quote-reply-input])]:scroll-mb-20",
						loaded && above ? "pt-2" : "pt-1",
					)}
				>
					{chat && !above ? <VoiceModelPrimerSlot tab={tab} /> : null}
					{chat && !above ? <WakeWordPrimerSlot tab={tab} /> : null}
					{chat && !above ? <PushPrimerSlot /> : null}
					{chat && !above ? <WorktreeNudgeSlot tab={tab} /> : null}
					{chat ? (
						<div data-slot="composer-area" className="flex flex-col gap-1">
							{selected && touch ? <SelectionToolbar docked>{selectionActions}</SelectionToolbar> : null}
							<StatusLine tab={tab} />
							<Composer tab={tab} host={slot} fileDrop={fileDrop} />
						</div>
					) : (
						<TaskFooter tab={tab} />
					)}
				</ScrollContent>
			</ScrollArea>
			{chat ? <ComputerUseBar tab={tab} /> : null}
		</div>
	);
}
