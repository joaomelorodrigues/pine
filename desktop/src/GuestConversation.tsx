// Read-only P2P guest view of a shared conversation.
// Runs inside the web client's opaque `sandbox="allow-scripts"` iframe and reuses Pine's real
// transcript, Markdown (CLEAN sanitization), Lightbox, ChatScroll, and disabled Composer chrome.
import {
	ArchiveIcon,
	ArrowUpIcon,
	BrainIcon,
	CheckIcon,
	CpuIcon,
	FolderIcon,
	GitBranchIcon,
	Link2OffIcon,
	PlusIcon,
	RefreshCwIcon,
	ShieldIcon,
	ShieldOffIcon,
	TriangleAlertIcon,
	UnplugIcon,
	XIcon,
} from "lucide-react";
import { Fragment, memo, useEffect, useState } from "react";
import { ChatScrollArea, ChatScrollButton, ChatScrollContent, ChatScrollItem, ChatScrollProvider, ChatScrollViewport } from "@/components/chat-scroll";
import { HoverTooltip } from "@/components/hover-tooltip";
import { LightboxGalleryProvider, LightboxGroupProvider } from "@/components/image-lightbox";
import { Logo } from "@/components/logo";
import { Printed } from "@/components/printed";
import { Pulse, STEPPED_TRACE_TITLE as STEPPED } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { cn } from "@/lib/utils";
import { bridge, type GuestShareEntry, type GuestShareSnapshot, type GuestShareState, type GuestShareTurn } from "./bridge.ts";
import { OwnerTurn } from "./Conversation.tsx";
import { applyGuestShareEvent } from "./guest-share-state.ts";
import { ImageLightbox, Markdown, MEDIA } from "./markdown.tsx";
import { baseName, cleanThought, oneLine, plural, short, took } from "./text.ts";
import { applyLook } from "./theme.ts";

const TRANSCRIPT = "mx-auto max-w-3xl px-7 pt-7 pb-[min(3rem,100cqh-4.75rem)] [&_[data-slot=bubble-content]]:text-read [&_[data-slot=message]]:text-read";

function guestMediaUrl(ref: string): string {
	return `${bridge.mediaBase ?? "pine-media://daemon"}/share/media/${encodeURIComponent(ref)}`;
}

function GuestToolStatus({ status }: { status: "run" | "ok" | "fail" }) {
	if (status === "run") return <Pulse />;
	if (status === "fail") return <XIcon className="text-destructive" />;
	return <CheckIcon className="text-muted-foreground" />;
}

const GuestToolCall = memo(function GuestToolCall({ entry }: { entry: GuestShareEntry }) {
	const status: "run" | "ok" | "fail" = entry.ok === undefined ? "run" : entry.ok ? "ok" : "fail";
	const subject = entry.subject ? oneLine(entry.subject) : "";
	const result = entry.result ? short(entry.result, 4000) : undefined;
	const images = entry.images ?? [];
	const more = Boolean(result || images.length);
	const line = (
		<TraceLine status={status === "run" ? "running" : status === "fail" ? "error" : undefined}>
			<TraceIcon>
				<GuestToolStatus status={status} />
			</TraceIcon>
			<TraceTitle className={cn("font-mono", STEPPED)} title={subject ? `${entry.tool ?? ""} ${subject}` : entry.tool}>
				<span data-tool>{entry.tool ?? ""}</span>
				{subject ? ` ${subject}` : null}
			</TraceTitle>
			{entry.ms !== undefined ? <TraceDescription className="whitespace-nowrap text-muted-foreground">{took(entry.ms)}</TraceDescription> : null}
		</TraceLine>
	);
	if (!more) return line;
	return (
		<TraceCollapsible>
			<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
			<TraceCollapsibleContent className="flex flex-col gap-2">
				{result ? <Printed sm text={result} failed={status === "fail"} /> : null}
				{images.map((ref) => (
					<div className={MEDIA.box.image} key={ref}>
						<ImageLightbox src={guestMediaUrl(ref)} ariaLabel="Enlarge image" />
					</div>
				))}
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
});

const GuestThought = memo(function GuestThought({ text, live }: { text: string; live: boolean }) {
	const [open, setOpen] = useState(false);
	const clean = cleanThought(text);
	const line = (
		<TraceLine status={live ? "running" : undefined}>
			<TraceIcon>
				<BrainIcon />
			</TraceIcon>
			<TraceTitle className={cn("shrink-0", STEPPED)}>{live ? "Thinking" : "Thought"}</TraceTitle>
		</TraceLine>
	);
	if (!clean) return line;
	return (
		<TraceCollapsible open={open} onOpenChange={setOpen}>
			<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
			<TraceCollapsibleContent>
				<div className="max-h-80 overflow-y-auto wrap-anywhere whitespace-pre-wrap select-text text-xs text-muted-foreground">
					{clean}
				</div>
			</TraceCollapsibleContent>
		</TraceCollapsible>
	);
});

function workGroupSummary(entries: GuestShareEntry[], live: boolean): string {
	const tools = entries.filter((e) => e.kind === "tool");
	const thoughts = entries.filter((e) => e.kind === "thinking").length;
	const failed = tools.filter((e) => e.ok === false).length;
	const by = new Map<string, number>();
	for (const t of tools) {
		const name = t.tool || "tool";
		by.set(name, (by.get(name) ?? 0) + 1);
	}
	const top = [...by].sort((a, b) => b[1] - a[1]);
	return [
		tools.length ? `${plural(tools.length, "tool call")}${live ? " so far" : ""}` : "",
		...top.slice(0, 3).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)),
		top.length > 3 ? `+${top.length - 3} more` : "",
		thoughts ? plural(thoughts, "thought") : "",
		failed ? `${failed} failed` : "",
	]
		.filter(Boolean)
		.join(" · ");
}

function GuestWorkGroup({ entries, live }: { entries: GuestShareEntry[]; live: boolean }) {
	const [open, setOpen] = useState(live);
	if (entries.length === 1 && !live) {
		const only = entries[0];
		return (
			<Trace>
				{only.kind === "thinking" ? (
					<GuestThought text={only.text ?? ""} live={false} />
				) : (
					<GuestToolCall entry={only} />
				)}
			</Trace>
		);
	}
	const summary = workGroupSummary(entries, live);
	return (
		<Trace>
			<TraceCollapsible open={open} onOpenChange={setOpen}>
				<TraceCollapsibleTrigger>
					<TraceLine status={live ? "running" : undefined}>
						<TraceIcon>{live ? <Pulse /> : <CheckIcon className="text-muted-foreground" />}</TraceIcon>
						<TraceTitle className={STEPPED}>{summary || "Working"}</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent className="flex flex-col gap-1">
					{entries.map((e, i) => (
						<Fragment key={i}>
							{e.kind === "thinking" ? (
								<GuestThought text={e.text ?? ""} live={live && i === entries.length - 1} />
							) : (
								<GuestToolCall entry={e} />
							)}
						</Fragment>
					))}
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}

type TurnSegment =
	| { kind: "work"; entries: GuestShareEntry[] }
	| { kind: "text"; text: string };

function segmentTurnEntries(turn: GuestShareTurn): TurnSegment[] {
	const segments: TurnSegment[] = [];
	let work: GuestShareEntry[] = [];
	const flushWork = () => {
		if (work.length) {
			segments.push({ kind: "work", entries: work });
			work = [];
		}
	};
	for (const entry of turn.entries) {
		if (entry.kind === "text") {
			flushWork();
			const text = entry.text ?? "";
			const prev = segments[segments.length - 1];
			if (prev && prev.kind === "text") prev.text += text;
			else segments.push({ kind: "text", text });
		} else {
			work.push(entry);
		}
	}
	flushWork();
	if (turn.answer && !segments.some((s) => s.kind === "text" && s.text.trim())) {
		segments.push({ kind: "text", text: turn.answer });
	}
	return segments;
}

const GuestTurnView = memo(function GuestTurnView({ turn }: { turn: GuestShareTurn }) {
	const isLive = turn.status === "running" || turn.status === "queued";
	const segments = segmentTurnEntries(turn);
	const images = turn.images.map((ref, idx) => ({ name: `image-${idx + 1}`, url: guestMediaUrl(ref) }));

	return (
		<LightboxGroupProvider groupId={`turn-${turn.taskId}`}>
			{turn.prompt || images.length > 0 ? (
				<ChatScrollItem messageId={`u-${turn.taskId}`}>
					<OwnerTurn text={turn.prompt} images={images.length ? images : undefined} />
				</ChatScrollItem>
			) : null}
			{segments.map((seg, i) => {
				const lastSeg = i === segments.length - 1;
				if (seg.kind === "work") {
					return (
						<ChatScrollItem key={`w-${turn.taskId}-${i}`} messageId={`w-${turn.taskId}-${i}`}>
							<GuestWorkGroup entries={seg.entries} live={isLive && lastSeg} />
						</ChatScrollItem>
					);
				}
				return (
					<ChatScrollItem key={`a-${turn.taskId}-${i}`} messageId={`a-${turn.taskId}-${i}`}>
						<Message data-item="answer">
							<MessageContent>
								<Markdown text={seg.text} live={isLive && lastSeg} />
							</MessageContent>
						</Message>
					</ChatScrollItem>
				);
			})}
			{isLive && segments.length === 0 ? (
				<ChatScrollItem messageId={`p-${turn.taskId}`}>
					<Trace>
						<TraceLine status="running">
							<TraceIcon>
								<Pulse />
							</TraceIcon>
							<TraceTitle className={STEPPED}>Working…</TraceTitle>
						</TraceLine>
					</Trace>
				</ChatScrollItem>
			) : null}
			{turn.status === "failed" && turn.error ? (
				<ChatScrollItem messageId={`e-${turn.taskId}`}>
					<Marker data-tone="bad" className="select-text">
						<MarkerIcon className="self-start translate-y-0.5 text-destructive">
							<TriangleAlertIcon />
						</MarkerIcon>
						<MarkerContent>{turn.error}</MarkerContent>
					</Marker>
				</ChatScrollItem>
			) : null}
		</LightboxGroupProvider>
	);
});

/**
 * Reuse of Pine's `#456` ConnectionStatusButton pattern on the left of the header when offline or
 * reconnecting: amber Spinner while reconnecting, destructive UnplugIcon while offline, opening a
 * stock DropdownMenu with host status and "Reconnect now".
 */
function GuestConnectionStatusButton({
	phase,
	hostName,
	detail,
}: {
	phase: "offline" | "reconnecting";
	hostName?: string;
	detail?: string;
}) {
	const [open, setOpen] = useState(false);
	const isOffline = phase === "offline";
	const heading = isOffline
		? hostName
			? `${hostName} offline`
			: "Host offline"
		: hostName
			? `Reconnecting to ${hostName}…`
			: "Reconnecting…";
	const tip = isOffline && detail ? `${heading} — ${detail}` : heading;
	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<HoverTooltip disabled={open}>
				<TooltipTrigger
					render={
						<DropdownMenuTrigger
							render={
								<Button
									variant={isOffline ? "destructive" : "ghost"}
									size="icon-sm"
									role="status"
									aria-live="polite"
									data-slot="connection-status"
									data-phase={phase}
									aria-label={`${tip}. Open connection menu`}
									className={cn(
										"shrink-0",
										!isOffline && "bg-warn-soft text-warn hover:bg-warn-soft hover:text-warn",
									)}
								/>
							}
						/>
					}
				>
					{isOffline ? <UnplugIcon aria-hidden="true" /> : <Spinner aria-hidden="true" />}
				</TooltipTrigger>
				<TooltipContent side="bottom" className="max-w-xs">
					{tip}
				</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent side="bottom" align="start" className="w-64">
				<DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
					<span className="font-medium text-foreground">{heading}</span>
					{detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuItem onClick={() => void bridge.retry()}>
					<RefreshCwIcon />
					Reconnect now
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * Pine's real Composer + ComposerFooterBar rendered as-is in disabled read-only mode so guests see
 * familiar conversation metadata (folder, branch, model, Read-only mode) without inventing bespoke
 * read-only footer strips.
 */
function GuestDisabledComposer({ snapshot }: { snapshot: GuestShareSnapshot }) {
	const folderLabel = snapshot.folder ? baseName(snapshot.folder) : "Agent workspace";
	const modelLabel = snapshot.model ? snapshot.model.split("/").pop() ?? snapshot.model : undefined;
	return (
		<div className="mx-auto flex w-full max-w-200 shrink-0 flex-col gap-1 px-4 pt-1 pb-2">
			<div data-slot="composer" className="@container/bar">
				<InputGroup className="rounded-xl bg-background/60 opacity-65">
					<InputGroupTextarea
						disabled
						rows={1}
						value=""
						readOnly
						placeholder="Read-only shared conversation"
						aria-label="Read-only shared conversation"
						className="min-h-10 resize-none py-2.5 text-sm"
					/>
					<InputGroupAddon align="block-end" className="min-w-0 justify-between gap-2 @max-sm/bar:gap-1.5 @max-sm/bar:px-2">
						<div className="flex min-w-0 flex-1 items-center gap-1">
							<InputGroupButton size="icon-sm" variant="outline" disabled className="rounded-full @max-sm/bar:size-7" aria-label="Attach files (disabled)">
								<PlusIcon />
							</InputGroupButton>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							<InputGroupButton size="icon-sm" variant="ghost" disabled className="@max-sm/bar:size-7" aria-label="Stash (disabled)">
								<ArchiveIcon />
							</InputGroupButton>
							<InputGroupButton size="icon-sm" variant="default" disabled className="rounded-full @max-sm/bar:size-7" aria-label="Send (disabled)">
								<ArrowUpIcon />
							</InputGroupButton>
						</div>
					</InputGroupAddon>
				</InputGroup>
			</div>
			<div data-slot="composer-footer-bar" data-state="readonly" className="@container/footer w-full min-w-0">
				<div className="flex h-6 w-full min-w-0 items-center gap-1 px-1 text-muted-foreground">
					<Button
						variant="ghost"
						size="xs"
						disabled
						className="min-w-0 shrink text-muted-foreground disabled:opacity-65 @max-sm/footer:size-6 @max-sm/footer:px-0!"
						aria-label={`Folder: ${folderLabel}`}
					>
						<FolderIcon data-icon="inline-start" />
						<span className="min-w-0 truncate @max-sm/footer:hidden">{folderLabel}</span>
					</Button>
					{snapshot.branch ? (
						<Button
							variant="ghost"
							size="xs"
							disabled
							className="min-w-0 shrink text-muted-foreground disabled:opacity-65 @max-md/footer:size-6 @max-md/footer:px-0!"
							aria-label={`Branch: ${snapshot.branch}`}
						>
							<GitBranchIcon data-icon="inline-start" />
							<span className="min-w-0 truncate @max-md/footer:hidden">{snapshot.branch}</span>
						</Button>
					) : null}
					<div aria-hidden="true" className="min-w-0 flex-1" />
					{modelLabel ? (
						<Button
							variant="ghost"
							size="xs"
							disabled
							className="min-w-0 shrink text-muted-foreground disabled:opacity-65 @max-xs/footer:size-6 @max-xs/footer:px-0!"
							aria-label={`Model: ${snapshot.model}`}
						>
							<CpuIcon data-icon="inline-start" />
							<span className="min-w-0 truncate @max-xs/footer:hidden">{modelLabel}</span>
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="xs"
						disabled
						data-control="mode"
						data-value="readonly"
						className="shrink-0 text-muted-foreground disabled:opacity-75 @max-md/footer:size-6 @max-md/footer:px-0!"
						aria-label="Mode: Read-only"
					>
						<ShieldIcon data-icon="inline-start" />
						<span className="min-w-0 truncate @max-md/footer:hidden">Read-only</span>
					</Button>
				</div>
			</div>
		</div>
	);
}

export function GuestConversation({ initial }: { initial: GuestShareState }) {
	const [state, setState] = useState<GuestShareState>(initial);

	useEffect(() => {
		applyLook(bridge.initialState?.prefs.look);
		const off = bridge.onGuestShare?.((update) => {
			if (update.kind === "state") {
				setState(update.state);
				return;
			}
			if (update.kind === "event") {
				setState((prev) => {
					if (!("snapshot" in prev) || !prev.snapshot) return prev;
					const nextSnap = applyGuestShareEvent(prev.snapshot, update.event);
					return { ...prev, snapshot: nextSnap };
				});
				return;
			}
			if (update.kind === "meta") {
				setState((prev) => {
					if (!("snapshot" in prev) || !prev.snapshot) return prev;
					const nextSnap: GuestShareSnapshot = {
						...prev.snapshot,
						...(update.title !== undefined ? { title: update.title } : {}),
						...(update.agent !== undefined ? { agent: { id: update.agent } } : {}),
						...(update.session !== undefined ? { session: update.session } : {}),
					};
					return { ...prev, snapshot: nextSnap };
				});
			}
		});
		bridge.ready();
		return off;
	}, []);

	const snapshot = "snapshot" in state ? state.snapshot : undefined;
	const title = snapshot?.title || "Shared conversation";

	useEffect(() => {
		document.title = snapshot?.title ? `${snapshot.title} — Pine` : "Shared conversation — Pine";
	}, [snapshot?.title]);

	const showConnStatus =
		state.status === "offline" || (state.status === "connecting" && state.phase === "reconnecting");
	const connPhase = state.status === "offline" ? "offline" : "reconnecting";
	const connHost = "hostName" in state ? state.hostName : snapshot?.hostName;
	const connDetail = "detail" in state ? state.detail : undefined;

	return (
		<div className="flex h-full min-h-0 w-full flex-col bg-background text-sm text-foreground">
			<header
				data-slot="guest-header"
				className="flex h-12 shrink-0 items-center gap-2 border-b px-3 sm:px-4"
			>
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<Logo className="size-4 shrink-0 text-foreground" />
					{showConnStatus ? (
						<GuestConnectionStatusButton phase={connPhase} hostName={connHost} detail={connDetail} />
					) : null}
					<span className="min-w-0 truncate font-medium text-foreground">{title}</span>
					{snapshot?.hostName ? (
						<span className="hidden truncate text-xs text-muted-foreground sm:inline">
							· {snapshot.hostName}
						</span>
					) : null}
				</div>
				{state.status === "live" ? (
					<Badge variant="outline" className="shrink-0 gap-1.5 text-xs font-normal text-muted-foreground">
						<span className="size-1.5 rounded-full bg-add" aria-hidden="true" />
						<span>Live</span>
						<span className="hidden sm:inline">· P2P</span>
					</Badge>
				) : null}
			</header>

			{state.status === "invalid" ? (
				<div className="flex flex-1 items-center justify-center p-6">
					<Empty className="max-w-sm">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<Link2OffIcon />
							</EmptyMedia>
							<EmptyTitle>This link is no longer valid</EmptyTitle>
							<EmptyDescription>
								{state.message || "Share links are single-use and expire after 24 hours. Ask the owner for a new link."}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				</div>
			) : state.status === "revoked" ? (
				<div className="flex flex-1 items-center justify-center p-6">
					<Empty className="max-w-sm">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<ShieldOffIcon />
							</EmptyMedia>
							<EmptyTitle>Access revoked</EmptyTitle>
							<EmptyDescription>
								{state.message || "The owner stopped sharing this conversation or revoked this browser's access."}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				</div>
			) : !snapshot ? (
				<div className="flex flex-1 items-center justify-center p-6">
					<Empty className="max-w-sm">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								{state.status === "offline" ? <UnplugIcon /> : <Spinner />}
							</EmptyMedia>
							<EmptyTitle>
								{state.status === "offline"
									? connHost
										? `${connHost} is offline`
										: "Waiting for host"
									: "Connecting to conversation…"}
							</EmptyTitle>
							<EmptyDescription>
								{connDetail ||
									(state.status === "offline"
										? "Reconnecting automatically as soon as the host comes back online."
										: "Establishing an encrypted peer-to-peer connection.")}
							</EmptyDescription>
						</EmptyHeader>
						{state.status === "offline" ? (
							<EmptyContent>
								<Button variant="outline" size="sm" onClick={() => void bridge.retry()}>
									<RefreshCwIcon data-icon="inline-start" />
									Retry now
								</Button>
							</EmptyContent>
						) : null}
					</Empty>
				</div>
			) : (
				<>
					<ChatScrollProvider autoScroll defaultScrollPosition="end">
						<LightboxGalleryProvider>
							<ChatScrollArea className="@container-size min-h-24 flex-1">
								<ChatScrollViewport>
									<ChatScrollContent className={TRANSCRIPT} aria-busy={snapshot.running}>
										{snapshot.turns.length === 0 ? (
											<ChatScrollItem className="my-auto">
												<Empty>
													<EmptyHeader>
														<EmptyTitle>No messages yet</EmptyTitle>
														<EmptyDescription>New messages from this conversation will appear here live.</EmptyDescription>
													</EmptyHeader>
												</Empty>
											</ChatScrollItem>
										) : (
											snapshot.turns.map((turn) => <GuestTurnView key={turn.taskId} turn={turn} />)
										)}
									</ChatScrollContent>
								</ChatScrollViewport>
								<ChatScrollButton />
							</ChatScrollArea>
						</LightboxGalleryProvider>
					</ChatScrollProvider>
					<GuestDisabledComposer snapshot={snapshot} />
				</>
			)}
		</div>
	);
}
