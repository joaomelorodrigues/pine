// Live P2P guest view of a shared conversation (viewer read-only or interactive chat).
// Runs inside the web client's opaque `sandbox="allow-scripts"` iframe and reuses Pine's real
// transcript, Markdown (CLEAN sanitization), Lightbox, ChatScroll, and Composer chrome.
import {
	ArchiveIcon,
	ArrowUpIcon,
	BrainIcon,
	CheckCheckIcon,
	CheckIcon,
	FilmIcon,
	FolderIcon,
	GitBranchIcon,
	LayersIcon,
	Link2OffIcon,
	ListChecksIcon,
	MessageSquareIcon,
	PlusIcon,
	RefreshCwIcon,
	ShieldCheckIcon,
	ShieldIcon,
	ShieldOffIcon,
	SparklesIcon,
	TriangleAlertIcon,
	UnplugIcon,
	XIcon,
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shareRoleCanChat } from "../../src/live-links.ts";
import { AgentAvatar } from "@/components/agent-avatar";
import { ModelIcon } from "@/components/model-icon";
import { ChatScrollArea, ChatScrollButton, ChatScrollContent, ChatScrollItem, ChatScrollProvider, ChatScrollViewport } from "@/components/chat-scroll";
import { EventRow } from "@/components/event-row";
import { HoverTooltip } from "@/components/hover-tooltip";
import { LightboxGalleryProvider, LightboxGroupProvider } from "@/components/image-lightbox";
import { Logo } from "@/components/logo";
import { Printed } from "@/components/printed";
import { Pulse, STEPPED_TRACE_TITLE as STEPPED } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { cn } from "@/lib/utils";
import { bridge, type GuestShareEntry, type GuestShareSnapshot, type GuestShareState, type GuestShareTurn } from "./bridge.ts";
import { CanvasSurface, createWebGuestCanvasTransport, SharedDesignView } from "./Canvas.tsx";
import type { CanvasSessionState, CanvasUpdateEvent, SharedDesignSnapshot, SurfaceCursor } from "../../src/canvas.ts";
import { OwnerTurn } from "./Conversation.tsx";
import { formatJoinNotice } from "./event-format.ts";
import { applyGuestShareEvent } from "./guest-share-state.ts";
import { GUEST_MEDIA_ACCEPT, guestMediaKind, LinkedText, Markdown, MAX_GUEST_MEDIA_BYTES, SharedMedia } from "./markdown.tsx";
import { mediaKind } from "./model.ts";
import { baseName, cleanThought, oneLine, plural, short, submitsOnEnter, took } from "./text.ts";
import { applyLook } from "./theme.ts";
import {
	extractMentionedHandles,
	matchRoomAgent,
	type RoomAgentInfo,
	type ShareAgentWorkingState,
	type ShareSeenState,
	type ShareTypingState,
	slugifyOwner,
} from "../../src/live-links.ts";

const MAX_GUEST_ATTACHMENTS = 4;

interface PendingBrowserMedia {
	id: string;
	kind: "image" | "video";
	name: string;
	previewUrl: string;
	dataBase64: string;
}

function readBrowserMediaBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const res = typeof reader.result === "string" ? reader.result : "";
			const comma = res.indexOf(",");
			resolve(comma >= 0 ? res.slice(comma + 1) : res);
		};
		reader.onerror = () => reject(new Error("Could not read file"));
		reader.readAsDataURL(file);
	});
}

function GuestHumanAvatar({ name }: { name: string }) {
	return (
		<span
			className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-secondary text-xs font-semibold text-secondary-foreground ring-1 ring-border/70"
			aria-hidden="true"
		>
			{name.slice(0, 1).toUpperCase()}
		</span>
	);
}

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
					<SharedMedia key={ref} src={guestMediaUrl(ref)} kind={mediaKind(ref)} ariaLabel="Enlarge image" />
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
						<TraceIcon>{live ? <Pulse /> : <ListChecksIcon />}</TraceIcon>
						<TraceTitle className={STEPPED}>{summary || "Working"}</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<Trace>
						{entries.map((e, i) => (
							<Fragment key={i}>
								{e.kind === "thinking" ? (
									<GuestThought text={e.text ?? ""} live={live && i === entries.length - 1} />
								) : (
									<GuestToolCall entry={e} />
								)}
							</Fragment>
						))}
					</Trace>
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

const GuestTurnView = memo(function GuestTurnView({
	turn,
	myShareId,
	hostName,
	agentInfo,
	canChat,
	seenReceipt,
}: {
	turn: GuestShareTurn;
	myShareId: string;
	hostName: string;
	agentInfo: { id: string; color?: string; initials?: string };
	canChat: boolean;
	seenReceipt?: { seenBy: string[] };
}) {
	if (turn.kind === "join") {
		if (!turn.joinEvent) return null;
		const notice = formatJoinNotice(turn.joinEvent);
		return (
			<ChatScrollItem messageId={`j-${turn.taskId}`}>
				<EventRow label={notice.label} body={notice.body} meta={notice.meta} pine at={turn.at} />
			</ChatScrollItem>
		);
	}
	if (turn.kind === "notice") {
		if (!turn.notice) return null;
		return (
			<ChatScrollItem messageId={`n-${turn.taskId}`}>
				<EventRow label={turn.notice.label} body={turn.notice.body} meta={turn.notice.meta} pine at={turn.at} />
			</ChatScrollItem>
		);
	}
	if (turn.kind === "guest") {
		const isMe = Boolean(turn.participant?.grantId && turn.participant.grantId === myShareId);
		const senderName = turn.participant?.name ?? "Guest";
		const guestMedia = turn.images.map((ref, idx) => ({ ref, kind: mediaKind(ref), name: `media-${idx + 1}`, url: guestMediaUrl(ref) }));
		if (isMe) {
			return (
				<LightboxGroupProvider groupId={`guest-turn-${turn.taskId}`}>
					<ChatScrollItem messageId={`g-${turn.taskId}`}>
						<Message align="end">
							<MessageContent>
								{turn.prompt ? (
									<Bubble align="end" variant="muted">
										<BubbleContent className="whitespace-pre-wrap select-text">
											<LinkedText text={turn.prompt} />
										</BubbleContent>
									</Bubble>
								) : null}
								{guestMedia.length > 0 ? (
									<div className="flex flex-wrap justify-end gap-2 pt-1">
										{guestMedia.map((m) => (
											<SharedMedia key={m.url} src={m.url} kind={m.kind} ariaLabel="Enlarge image" />
										))}
									</div>
								) : null}
								{seenReceipt ? (
									<MessageFooter className="justify-end gap-1 px-0 text-[11px] text-muted-foreground">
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
									</MessageFooter>
								) : null}
							</MessageContent>
						</Message>
					</ChatScrollItem>
				</LightboxGroupProvider>
			);
		}
		return (
			<LightboxGroupProvider groupId={`guest-turn-${turn.taskId}`}>
				<ChatScrollItem messageId={`g-${turn.taskId}`}>
					<Message align="start">
						<MessageContent>
							<MessageHeader className="flex items-center gap-2">
								<GuestHumanAvatar name={senderName} />
								<span className="font-medium text-foreground">{senderName}</span>
								<Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal">Guest</Badge>
							</MessageHeader>
							{turn.prompt ? (
								<Bubble align="start" variant="outline">
									<BubbleContent className="whitespace-pre-wrap select-text">
										<LinkedText text={turn.prompt} />
									</BubbleContent>
								</Bubble>
							) : null}
							{guestMedia.length > 0 ? (
								<div className="flex flex-wrap gap-2 pt-1">
									{guestMedia.map((m) => (
										<SharedMedia key={m.url} src={m.url} kind={m.kind} ariaLabel="Enlarge image" />
									))}
								</div>
							) : null}
						</MessageContent>
					</Message>
				</ChatScrollItem>
			</LightboxGroupProvider>
		);
	}
	if (turn.kind === "room") {
		const roomMedia = turn.images.map((ref, idx) => ({ ref, kind: mediaKind(ref), name: `media-${idx + 1}`, url: guestMediaUrl(ref) }));
		if (canChat) {
			return (
				<LightboxGroupProvider groupId={`room-turn-${turn.taskId}`}>
					<ChatScrollItem messageId={`r-${turn.taskId}`}>
						<Message align="start">
							<MessageContent>
								<MessageHeader className="flex items-center gap-2">
									<GuestHumanAvatar name={hostName} />
									<span className="font-medium text-foreground">{hostName}</span>
									<Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal">Host</Badge>
								</MessageHeader>
								{turn.prompt ? (
									<Bubble align="start" variant="outline">
										<BubbleContent className="whitespace-pre-wrap select-text">
											<LinkedText text={turn.prompt} />
										</BubbleContent>
									</Bubble>
								) : null}
								{roomMedia.length > 0 ? (
									<div className="flex flex-wrap gap-2 pt-1">
										{roomMedia.map((m) => (
											<SharedMedia key={m.url} src={m.url} kind={m.kind} ariaLabel="Enlarge image" />
										))}
									</div>
								) : null}
							</MessageContent>
						</Message>
					</ChatScrollItem>
				</LightboxGroupProvider>
			);
		}
		return (
			<ChatScrollItem messageId={`r-${turn.taskId}`}>
				<OwnerTurn text={turn.prompt} from={`${hostName} · Guests only`} images={roomMedia.length ? roomMedia : undefined} />
			</ChatScrollItem>
		);
	}
	const isLive = turn.status === "running" || turn.status === "queued";
	const segments = segmentTurnEntries(turn);
	const images = turn.images.map((ref, idx) => ({ ref, kind: mediaKind(ref), name: `media-${idx + 1}`, url: guestMediaUrl(ref) }));
	const answerImages = (turn.answerImages ?? []).map((ref, idx) => ({ ref, kind: mediaKind(ref), name: `generated-${idx + 1}`, url: guestMediaUrl(ref) }));
	const speakerAvatar = turn.responder
		? { id: turn.responder.name, color: turn.responder.color, initials: turn.responder.initials }
		: agentInfo;
	const speakerName = turn.responder?.name ?? agentInfo.id;
	const speakerOwner = turn.responder?.kind === "remote-agent" ? (turn.responder.hostName || hostName) : hostName;

	return (
		<LightboxGroupProvider groupId={`turn-${turn.taskId}`}>
			{turn.prompt || images.length > 0 ? (
				<ChatScrollItem messageId={`u-${turn.taskId}`}>
					{canChat ? (
						<Message align="start">
							<MessageContent>
								<MessageHeader className="flex items-center gap-2">
									<GuestHumanAvatar name={hostName} />
									<span className="font-medium text-foreground">{hostName}</span>
									<Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal">Host</Badge>
								</MessageHeader>
								{turn.prompt ? (
									<Bubble align="start" variant="outline">
										<BubbleContent className="whitespace-pre-wrap select-text">
											<LinkedText text={turn.prompt} />
										</BubbleContent>
									</Bubble>
								) : null}
								{images.length > 0 ? (
									<div className="flex flex-wrap gap-2 pt-1">
										{images.map((img) => (
											<SharedMedia key={img.url} src={img.url} kind={img.kind} ariaLabel="Enlarge image" />
										))}
									</div>
								) : null}
							</MessageContent>
						</Message>
					) : (
						<OwnerTurn text={turn.prompt} images={images.length ? images : undefined} />
					)}
				</ChatScrollItem>
			) : null}
			{answerImages.length > 0 && segments.length === 0 ? (
				<ChatScrollItem key={`ai-${turn.taskId}`} messageId={`ai-${turn.taskId}`}>
					<Message data-item="answer">
						<MessageContent>
							{canChat || turn.responder ? (
								<MessageHeader className="mb-1 flex items-center gap-2">
									<AgentAvatar agent={speakerAvatar} size="sm" className="ring-1 ring-border/80 bg-secondary/70" />
									<span className="font-medium text-foreground">{speakerName}</span>
									<Badge variant="outline" className="h-5 gap-1 border-info/35 bg-info/5 px-1.5 text-[11px] font-normal text-foreground/80">
										<ShieldCheckIcon className="size-3 text-info" />
										<span>
											{speakerOwner}&apos;s agent{turn.responder?.sandboxed ? " · sandboxed" : ""}
										</span>
									</Badge>
								</MessageHeader>
							) : null}
							<div className={cn(canChat && "border-l-2 border-info/55 pl-3.5")}>
								<div className="mb-2 flex flex-wrap gap-2">
									{answerImages.map((img) => (
										<SharedMedia key={img.url} src={img.url} kind={img.kind} alt={img.name} ariaLabel="Enlarge generated image" />
									))}
								</div>
							</div>
						</MessageContent>
					</Message>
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
								{i === 0 && (canChat || turn.responder) ? (
									<MessageHeader className="mb-1 flex items-center gap-2">
										<AgentAvatar agent={speakerAvatar} size="sm" className="ring-1 ring-border/80 bg-secondary/70" />
										<span className="font-medium text-foreground">{speakerName}</span>
										<Badge variant="outline" className="h-5 gap-1 border-info/35 bg-info/5 px-1.5 text-[11px] font-normal text-foreground/80">
											<ShieldCheckIcon className="size-3 text-info" />
											<span>
												{speakerOwner}&apos;s agent{turn.responder?.sandboxed ? " · sandboxed" : ""}
											</span>
										</Badge>
									</MessageHeader>
								) : null}
								<div className={cn(canChat && "border-l-2 border-info/55 pl-3.5")}>
									{i === 0 && answerImages.length > 0 ? (
										<div className="mb-2 flex flex-wrap gap-2">
											{answerImages.map((img) => (
												<SharedMedia key={img.url} src={img.url} kind={img.kind} alt={img.name} ariaLabel="Enlarge generated image" />
											))}
										</div>
									) : null}
									<Markdown
										text={seg.text}
										live={isLive && lastSeg}
										where={{ agent: speakerName, guestShare: true, id: `guest:${turn.taskId}:${i}` }}
									/>
								</div>
							</MessageContent>
						</Message>
					</ChatScrollItem>
				);
			})}
			{isLive && !turn.silentStart && segments.length === 0 && answerImages.length === 0 ? (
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
	const placeholder = "Read-only shared conversation";
	const modeLabel = "Read-only";
	return (
		<div className="mx-auto flex w-full max-w-200 shrink-0 flex-col gap-1 px-4 pt-1 pb-2">
			<div data-slot="composer" className="@container/bar">
				<InputGroup className="rounded-xl bg-background/60 opacity-65">
					<InputGroupTextarea
						disabled
						rows={1}
						value=""
						readOnly
						placeholder={placeholder}
						aria-label={placeholder}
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
							<ModelIcon model={snapshot.model} data-icon="inline-start" />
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
						aria-label={`Mode: ${modeLabel}`}
					>
						<ShieldIcon data-icon="inline-start" />
						<span className="min-w-0 truncate @max-md/footer:hidden">{modeLabel}</span>
					</Button>
				</div>
			</div>
		</div>
	);
}

/** Interactive composer for `role === "chat"` links in a web browser (supports messaging and `@` asking room agents). */
function GuestComposer({
	snapshot,
	online,
	typers,
	workingAgents,
	onDisplayNameChange,
}: {
	snapshot: GuestShareSnapshot;
	online: boolean;
	typers: ShareTypingState[];
	workingAgents: ShareAgentWorkingState[];
	onDisplayNameChange?: (name: string) => void;
}) {
	const folderLabel = snapshot.folder ? baseName(snapshot.folder) : "Agent workspace";
	const modelLabel = snapshot.model ? snapshot.model.split("/").pop() ?? snapshot.model : undefined;
	const [draft, setDraft] = useState("");
	const [pendingMedia, setPendingMedia] = useState<PendingBrowserMedia[]>([]);
	const [dragOver, setDragOver] = useState(false);
	const [inFlight, setInFlight] = useState(0);
	const [error, setError] = useState<string | undefined>();
	const [pickIdx, setPickIdx] = useState(0);
	const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
	const [storage, setStorage] = useState<Record<string, string>>(() => bridge.initialState?.prefs.storage ?? {});
	const [displayName, setDisplayName] = useState<string>(
		() => bridge.initialState?.prefs.storage?.["pine.guestName"]?.trim() || "Guest",
	);
	const [editingName, setEditingName] = useState(false);
	const [nameDraft, setNameDraft] = useState(displayName);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const typingTimer = useRef<number | undefined>(undefined);
	const wasTyping = useRef(false);
	const lastTypingAt = useRef(0);
	const pendingUrlsRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		const urls = pendingUrlsRef.current;
		return () => {
			for (const url of urls) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	const addFiles = async (files: Iterable<File>) => {
		const incoming: PendingBrowserMedia[] = [];
		for (const file of files) {
			const kind = guestMediaKind(file);
			if (!kind) {
				setError(`Unsupported file type (${file.type || file.name}). Use PNG, JPEG, GIF, WebP, MP4, WebM, or MOV.`);
				continue;
			}
			if (file.size === 0 || file.size > MAX_GUEST_MEDIA_BYTES) {
				setError(`${file.name} exceeds the 30 MB attachment limit.`);
				continue;
			}
			try {
				const dataBase64 = await readBrowserMediaBase64(file);
				const previewUrl = URL.createObjectURL(file);
				pendingUrlsRef.current.add(previewUrl);
				incoming.push({
					id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
					kind,
					name: file.name || (kind === "video" ? "video.mp4" : "image.png"),
					previewUrl,
					dataBase64,
				});
			} catch {
				setError(`Could not read ${file.name}.`);
			}
		}
		if (!incoming.length) return;
		setError(undefined);
		setPendingMedia((prev) => {
			const room = Math.max(0, MAX_GUEST_ATTACHMENTS - prev.length);
			const accepted = incoming.slice(0, room);
			for (const dropped of incoming.slice(room)) {
				URL.revokeObjectURL(dropped.previewUrl);
				pendingUrlsRef.current.delete(dropped.previewUrl);
			}
			return [...prev, ...accepted];
		});
	};

	const removePendingMedia = (id: string) => {
		setPendingMedia((prev) => {
			const hit = prev.find((item) => item.id === id);
			if (hit) {
				URL.revokeObjectURL(hit.previewUrl);
				pendingUrlsRef.current.delete(hit.previewUrl);
			}
			return prev.filter((item) => item.id !== id);
		});
	};

	useEffect(() => {
		onDisplayNameChange?.(displayName);
	}, [displayName, onDisplayNameChange]);

	useEffect(() => {
		if (!online || !bridge.guestShareTyping) {
			if (wasTyping.current) {
				wasTyping.current = false;
				bridge.guestShareTyping?.(false, displayName);
			}
			return;
		}
		if (typingTimer.current !== undefined) window.clearTimeout(typingTimer.current);
		if (draft.trim()) {
			const now = Date.now();
			wasTyping.current = true;
			if (now - lastTypingAt.current >= 2200) {
				lastTypingAt.current = now;
				bridge.guestShareTyping(true, displayName);
			}
			typingTimer.current = window.setTimeout(() => {
				typingTimer.current = undefined;
				wasTyping.current = false;
				bridge.guestShareTyping?.(false, displayName);
			}, 3200);
		} else if (wasTyping.current) {
			wasTyping.current = false;
			bridge.guestShareTyping(false, displayName);
		}
		return () => {
			if (typingTimer.current !== undefined) {
				window.clearTimeout(typingTimer.current);
				typingTimer.current = undefined;
			}
		};
	}, [online, draft, displayName]);

	const roomAgents: RoomAgentInfo[] = snapshot.agents?.length
		? snapshot.agents
		: [
				{
					id: snapshot.agent.id,
					handle: snapshot.agent.id,
					qualifiedHandle: `${snapshot.agent.id}:${slugifyOwner(snapshot.hostName)}`,
					owner: "host",
					ownerName: snapshot.hostName,
					online: true,
					color: snapshot.agent.color,
					initials: snapshot.agent.initials,
				},
			];

	const mentionMatch = mentionDismissed !== draft ? /(?:^|\s)@([^\s@]*)$/.exec(draft) : null;
	const mentionQuery = mentionMatch ? mentionMatch[1].toLowerCase() : null;
	const mentionChoices = mentionQuery === null
		? []
		: roomAgents.filter(
				(a) =>
					!mentionQuery ||
					a.handle.toLowerCase().includes(mentionQuery) ||
					a.qualifiedHandle.toLowerCase().includes(mentionQuery) ||
					a.ownerName.toLowerCase().includes(mentionQuery),
			);

	const chooseAgent = (a: RoomAgentInfo) => {
		setDraft((cur) => cur.replace(/(?:^|\s)@[^\s@]*$/, (m) => `${/^\s/.test(m) ? m[0] : ""}@${a.handle} `));
		setPickIdx(0);
		setMentionDismissed(null);
		inputRef.current?.focus();
	};

	useEffect(() => {
		if (bridge.initialState?.prefs.storage?.["pine.guestName"]) return;
		void bridge.state().then((app) => {
			const nextStorage = app.prefs.storage ?? {};
			setStorage(nextStorage);
			const saved = nextStorage["pine.guestName"]?.trim();
			if (saved) {
				setDisplayName(saved);
				setNameDraft(saved);
			}
		}).catch(() => {});
	}, []);

	const saveDisplayName = () => {
		const clean = nameDraft.trim().slice(0, 60);
		setEditingName(false);
		if (!clean || clean === displayName) {
			setNameDraft(displayName);
			return;
		}
		setDisplayName(clean);
		setNameDraft(clean);
		const nextStorage = { ...storage, "pine.guestName": clean };
		setStorage(nextStorage);
		void bridge.prefs({ storage: nextStorage }).catch(() => {});
	};

	const submit = () => {
		const text = draft.trim();
		const queuedMedia = pendingMedia;
		if ((!text && queuedMedia.length === 0) || !online || !bridge.guestSharePost) return;
		if (wasTyping.current) {
			wasTyping.current = false;
			bridge.guestShareTyping?.(false, displayName);
		}
		setError(undefined);
		setDraft("");
		if (queuedMedia.length > 0) setPendingMedia([]);
		setInFlight((n) => n + 1);
		if (queuedMedia.length === 0) {
			const multiMention = extractMentionedHandles(text).length > 1;
			const matched = matchRoomAgent(text, roomAgents);
			const run =
				matched && matched.body && typeof bridge.guestShareAsk === "function"
					? bridge.guestShareAsk(matched.agent.id, multiMention ? text : matched.body, displayName, matched.agent.grantId)
					: bridge.guestSharePost(text, displayName);
			void run
				.catch((e) => setError(e instanceof Error ? e.message : "Could not send message."))
				.finally(() => setInFlight((n) => Math.max(0, n - 1)));
			return;
		}
		void (async () => {
			try {
				const uploadedRefs: string[] = [];
				if (bridge.guestShareUpload) {
					for (const item of queuedMedia) {
						const up = await bridge.guestShareUpload(item.dataBase64);
						if (up?.ref) uploadedRefs.push(up.ref);
					}
				}
				if (text || uploadedRefs.length > 0) {
					await bridge.guestSharePost!(text, displayName, uploadedRefs.length ? uploadedRefs : undefined);
				}
			} catch (e) {
				setError(e instanceof Error ? e.message : "Could not send message.");
			} finally {
				for (const item of queuedMedia) {
					URL.revokeObjectURL(item.previewUrl);
					pendingUrlsRef.current.delete(item.previewUrl);
				}
				setInFlight((n) => Math.max(0, n - 1));
			}
		})();
	};

	return (
		<div className="mx-auto flex w-full max-w-200 shrink-0 flex-col gap-1 px-4 pt-1 pb-2">
			{typers.length > 0 || workingAgents.length > 0 ? (
				<div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
					{workingAgents.map((w) => (
						<span key={`${w.grantId ?? "host"}:${w.agent}`} className="inline-flex items-center gap-1.5">
							<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
								<Pulse className="size-1.5" />
							</span>
							<span>
								<span className="font-medium text-foreground/85">{w.agent}</span>
								{w.ownerName ? ` (${w.ownerName})` : ""} is working…
							</span>
						</span>
					))}
					{typers.length > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
								<span className="size-1.5 animate-pulse rounded-full bg-info" />
							</span>
							<span>
								{typers.length === 1
									? `${typers[0].who} is typing…`
									: `${typers.map((t) => t.who).join(", ")} are typing…`}
							</span>
						</span>
					) : null}
				</div>
			) : null}
			<div data-slot="composer" className="relative @container/bar">
				{mentionChoices.length > 0 ? (
					<div
						role="listbox"
						aria-label="Ask an agent in this room"
						className="absolute right-0 bottom-full left-0 z-20 mb-1.5 max-h-48 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-xs shadow-md"
					>
						{mentionChoices.map((a, i) => (
							<button
								key={`${a.owner}:${a.grantId ?? ""}:${a.id}`}
								type="button"
								disabled={!a.online}
								onMouseDown={(e) => (e.preventDefault(), chooseAgent(a))}
								className={cn(
									"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors disabled:opacity-45",
									i === Math.min(pickIdx, mentionChoices.length - 1) ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
								)}
							>
								<AgentAvatar agent={{ id: a.id, color: a.color, initials: a.initials }} size="xs" className="ring-1 ring-border/70" />
								<span className="shrink-0 whitespace-nowrap font-medium">@{a.handle}</span>
								<span className="min-w-0 flex-1 truncate text-muted-foreground">
									{a.ownerName}&apos;s agent · {a.online ? "sandboxed" : "offline"}
								</span>
							</button>
						))}
					</div>
				) : null}
				<input
					ref={fileInputRef}
					type="file"
					accept={GUEST_MEDIA_ACCEPT}
					multiple
					className="hidden"
					onChange={(e) => {
						if (e.target.files?.length) void addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<InputGroup
					className={cn("rounded-xl bg-background transition-colors", dragOver && "ring-2 ring-info/60")}
					onDragOver={(e) => {
						if (!online || !bridge.guestShareUpload) return;
						e.preventDefault();
						setDragOver(true);
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={(e) => {
						e.preventDefault();
						setDragOver(false);
						if (!online || !bridge.guestShareUpload) return;
						const files = Array.from(e.dataTransfer.files ?? []);
						if (files.length) void addFiles(files);
					}}
				>
					{pendingMedia.length > 0 ? (
						<div className="flex flex-wrap gap-2 px-3 pt-2.5">
							{pendingMedia.map((item) => (
								<div key={item.id} className="group relative size-14 overflow-hidden rounded-lg border border-border/70 bg-muted/30">
									{item.kind === "video" ? (
										<>
											<video src={item.previewUrl} muted playsInline preload="metadata" className="size-full object-cover" />
											<span className="pointer-events-none absolute bottom-0.5 left-0.5 grid size-4 place-items-center rounded bg-background/85 text-foreground">
												<FilmIcon className="size-2.5" />
											</span>
										</>
									) : (
										<img src={item.previewUrl} alt={item.name} className="size-full object-cover" />
									)}
									<button
										type="button"
										aria-label={`Remove ${item.name}`}
										onClick={() => removePendingMedia(item.id)}
										className="absolute top-0.5 right-0.5 grid size-4 place-items-center rounded-full bg-background/85 text-foreground shadow-xs hover:bg-background"
									>
										<XIcon className="size-2.5" />
									</button>
								</div>
							))}
						</div>
					) : null}
					<InputGroupTextarea
						ref={inputRef}
						rows={1}
						value={draft}
						disabled={!online}
						placeholder={
							online
								? `Message room · @ to address agents`
								: `${snapshot.hostName} is offline — reconnecting…`
						}
						aria-label={`Message ${snapshot.hostName} & ${snapshot.agent.id}`}
						className="min-h-10 max-h-40 resize-none py-2.5 text-sm"
						onChange={(e) => {
							setDraft(e.target.value);
							setPickIdx(0);
							setMentionDismissed(null);
							if (error) setError(undefined);
						}}
						onPaste={(e) => {
							if (!online || !bridge.guestShareUpload) return;
							const files: File[] = [];
							for (const item of Array.from(e.clipboardData?.items ?? [])) {
								if (item.kind === "file") {
									const f = item.getAsFile();
									if (f && guestMediaKind(f)) files.push(f);
								}
							}
							if (files.length) {
								e.preventDefault();
								void addFiles(files);
							}
						}}
						onKeyDown={(e) => {
							const native = e.nativeEvent as KeyboardEvent;
							if (native.isComposing) return;
							if (mentionChoices.length > 0) {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									setPickIdx((i) => (i + 1) % mentionChoices.length);
									return;
								}
								if (e.key === "ArrowUp") {
									e.preventDefault();
									setPickIdx((i) => (i - 1 + mentionChoices.length) % mentionChoices.length);
									return;
								}
								if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
									e.preventDefault();
									chooseAgent(mentionChoices[Math.min(pickIdx, mentionChoices.length - 1)]);
									return;
								}
								if (e.key === "Escape") {
									e.preventDefault();
									setMentionDismissed(draft);
									return;
								}
							}
							if (submitsOnEnter(e, false)) {
								e.preventDefault();
								submit();
							}
						}}
					/>
					<InputGroupAddon align="block-end" className="min-w-0 justify-between gap-2 @max-sm/bar:gap-1.5 @max-sm/bar:px-2">
						<div className="flex min-w-0 items-center gap-1.5">
							{bridge.guestShareUpload ? (
								<InputGroupButton
									size="icon-sm"
									variant="ghost"
									disabled={!online || pendingMedia.length >= MAX_GUEST_ATTACHMENTS}
									className="shrink-0 rounded-full @max-sm/bar:size-7"
									aria-label="Attach image or video"
									title="Attach image or video (PNG, JPEG, GIF, WebP, MP4, WebM, MOV)"
									onClick={() => fileInputRef.current?.click()}
								>
									<PlusIcon className="size-4" />
								</InputGroupButton>
							) : null}
							<span className={cn("min-w-0 truncate text-[11px]", error ? "text-destructive" : "text-muted-foreground")}>
								{error || `Type @ to address an agent directly (sandboxed).`}
							</span>
						</div>
						<InputGroupButton
							size="icon-sm"
							variant={(draft.trim() || pendingMedia.length > 0) && online ? "default" : "ghost"}
							disabled={(!draft.trim() && pendingMedia.length === 0) || !online}
							className="shrink-0 rounded-full @max-sm/bar:size-7"
							aria-label="Send message"
							onClick={() => submit()}
						>
							{inFlight > 0 && !draft.trim() && pendingMedia.length === 0 ? <Spinner /> : <ArrowUpIcon />}
						</InputGroupButton>
					</InputGroupAddon>
				</InputGroup>
			</div>
			<div data-slot="composer-footer-bar" data-state="chat" className="@container/footer w-full min-w-0">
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
							<ModelIcon model={snapshot.model} data-icon="inline-start" />
							<span className="min-w-0 truncate @max-xs/footer:hidden">{modelLabel}</span>
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="xs"
						disabled
						data-control="mode"
						data-value="chat"
						className="shrink-0 text-muted-foreground disabled:opacity-75 @max-md/footer:size-6 @max-md/footer:px-0!"
						aria-label="Mode: Can chat"
					>
						<MessageSquareIcon data-icon="inline-start" />
						<span className="min-w-0 truncate @max-md/footer:hidden">Can chat</span>
					</Button>
					{editingName ? (
						<form
							className="flex shrink-0 items-center gap-1"
							onSubmit={(e) => {
								e.preventDefault();
								saveDisplayName();
							}}
						>
							<Input
								value={nameDraft}
								onChange={(e) => setNameDraft(e.target.value)}
								onBlur={saveDisplayName}
								autoFocus
								aria-label="Guest display name"
								className="h-5 w-28 px-1.5 text-[11px]"
							/>
							<Button type="submit" variant="ghost" size="icon-xs" className="size-5" aria-label="Save name">
								<CheckIcon className="size-3" />
							</Button>
						</form>
					) : (
						<button
							type="button"
							className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
							title="Click to change your display name"
							onClick={() => {
								setNameDraft(displayName);
								setEditingName(true);
							}}
						>
							as <span className="font-medium text-foreground/85">{displayName}</span>
						</button>
					)}
				</div>
			</div>
		</div>
	);
}

export function GuestConversation({ initial }: { initial: GuestShareState }) {
	const [state, setState] = useState<GuestShareState>(initial);
	const [typers, setTypers] = useState<ShareTypingState[]>([]);
	const [seenList, setSeenList] = useState<ShareSeenState[]>(() =>
		"snapshot" in initial && initial.snapshot?.seen ? initial.snapshot.seen : [],
	);
	const [workingAgents, setWorkingAgents] = useState<ShareAgentWorkingState[]>(() =>
		"snapshot" in initial && initial.snapshot?.workingAgents ? initial.snapshot.workingAgents : [],
	);
	const [sidePane, setSidePane] = useState<"canvas" | "design" | null>(() =>
		"snapshot" in initial && initial.snapshot?.canvas?.open && initial.snapshot.canvas.items.length ? "canvas" : null,
	);
	const [canvasState, setCanvasState] = useState<CanvasSessionState | undefined>(() =>
		"snapshot" in initial ? initial.snapshot?.canvas : undefined,
	);
	const [canvasEvent, setCanvasEvent] = useState<{ seq: number; event: CanvasUpdateEvent } | undefined>(undefined);
	const [designSnapshot, setDesignSnapshot] = useState<SharedDesignSnapshot | null | undefined>(undefined);
	const [cursors, setCursors] = useState<SurfaceCursor[]>(() =>
		"snapshot" in initial && initial.snapshot?.cursors ? initial.snapshot.cursors : [],
	);
	const canvasSeqRef = useRef(0);
	const guestNameRef = useRef<string>(bridge.initialState?.prefs.storage?.["pine.guestName"]?.trim() || "Guest");
	const lastSeenSentRef = useRef(0);

	useEffect(() => {
		applyLook(bridge.initialState?.prefs.look);
		const off = bridge.onGuestShare?.((update) => {
			if (update.kind === "state") {
				setState(update.state);
				if ("snapshot" in update.state && update.state.snapshot) {
					if (update.state.snapshot.seen) setSeenList(update.state.snapshot.seen);
					if (update.state.snapshot.workingAgents) setWorkingAgents(update.state.snapshot.workingAgents);
					if (update.state.snapshot.canvas) {
						setCanvasState(update.state.snapshot.canvas);
						if (update.state.snapshot.canvas.open && update.state.snapshot.canvas.items.length) {
							setSidePane((cur) => cur ?? "canvas");
						}
					}
					if (update.state.snapshot.cursors) setCursors(update.state.snapshot.cursors);
				}
				return;
			}
			if (update.kind === "canvas") {
				const ev = update.canvas;
				setCanvasEvent({ seq: ++canvasSeqRef.current, event: ev });
				if ((ev.kind === "list" || ev.kind === "delete") && ev.state) setCanvasState(ev.state);
				else if (ev.kind === "doc" && ev.sessionState) setCanvasState(ev.sessionState);
				if ((ev.kind === "doc" && ev.open !== false) || (ev.kind === "list" && ev.state.open && ev.state.activeId)) setSidePane("canvas");
				return;
			}
			if (update.kind === "design") {
				setDesignSnapshot(update.snapshot);
				return;
			}
			if (update.kind === "presence") {
				const p = update.presence;
				if (p.kind === "cursor") {
					const k = `${p.surface}:${p.targetId}:${p.actorId}`;
					setCursors((prev) => {
						const rest = prev.filter((x) => `${x.surface}:${x.targetId}:${x.actorId}` !== k);
						if (p.visible === false && p.data === undefined) return rest;
						return [...rest, p];
					});
					return;
				}
				if (p.kind === "typing") {
					setTypers((prev) => {
						const key = p.grantId ?? "host";
						const next = prev.filter((x) => (x.grantId ?? "host") !== key);
						return p.active ? [...next, p] : next;
					});
				} else if (p.kind === "seen") {
					setSeenList((prev) => {
						const key = p.grantId ?? "host";
						const next = prev.filter((x) => (x.grantId ?? "host") !== key);
						return [...next, p];
					});
				} else if (p.kind === "working") {
					setWorkingAgents((prev) => {
						const key = `${p.grantId ?? "host"}:${p.agent}`;
						const next = prev.filter((x) => `${x.grantId ?? "host"}:${x.agent}` !== key);
						return p.active ? [...next, p] : next;
					});
				}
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
						...(update.role !== undefined ? { role: update.role } : {}),
						...(update.agent !== undefined ? { agent: { id: update.agent } } : {}),
						...(update.session !== undefined ? { session: update.session } : {}),
						...(update.agents !== undefined ? { agents: update.agents } : {}),
					};
					return { ...prev, snapshot: nextSnap };
				});
			}
		});
		bridge.ready();
		return off;
	}, []);

	// Expire stale typing indicators in browser view.
	useEffect(() => {
		if (!typers.length) return;
		const id = window.setInterval(() => {
			const now = Date.now();
			setTypers((prev) => prev.filter((t) => now - t.ts <= 6000));
		}, 2000);
		return () => window.clearInterval(id);
	}, [typers.length]);

	const snapshot = "snapshot" in state ? state.snapshot : undefined;
	const latestTaskId = snapshot ? snapshot.turns.reduce((m, t) => (t.taskId > m ? t.taskId : m), 0) : 0;

	const canChat = shareRoleCanChat(snapshot?.role);

	useEffect(() => {
		if (state.status !== "live" || !canChat || latestTaskId <= lastSeenSentRef.current) return;
		lastSeenSentRef.current = latestTaskId;
		bridge.guestShareSeen?.(latestTaskId, guestNameRef.current);
	}, [state.status, canChat, latestTaskId]);

	const lastMyTaskId = snapshot
		? (() => {
				for (let i = snapshot.turns.length - 1; i >= 0; i--) {
					const t = snapshot.turns[i];
					if (t.kind === "guest" && t.participant?.grantId === snapshot.shareId) return t.taskId;
				}
				return undefined;
			})()
		: undefined;
	const otherSeenList = snapshot ? seenList.filter((s) => s.grantId !== snapshot.shareId) : [];
	const otherTypers = snapshot ? typers.filter((t) => t.grantId !== snapshot.shareId) : [];
	const title = snapshot?.title || "Shared conversation";

	useEffect(() => {
		document.title = snapshot?.title ? `${snapshot.title} — Pine` : "Shared conversation — Pine";
	}, [snapshot?.title]);

	const showConnStatus =
		state.status === "offline" || (state.status === "connecting" && state.phase === "reconnecting");
	const connPhase = state.status === "offline" ? "offline" : "reconnecting";
	const connHost = "hostName" in state ? state.hostName : snapshot?.hostName;
	const connDetail = "detail" in state ? state.detail : undefined;

	const webCanvasTransport = useMemo(
		() =>
			snapshot
				? createWebGuestCanvasTransport({
						shareId: snapshot.shareId,
						role: snapshot.role ?? "viewer",
						guestName: guestNameRef.current,
					})
				: undefined,
		[snapshot?.shareId, snapshot?.role],
	);
	const fetchWebDesign = useCallback(
		() => bridge.guestShareDesignGet?.() ?? Promise.resolve({ snapshot: null, cursors: [] }),
		[],
	);
	const sendWebDesignCursor = useCallback(
		(payload: { targetId: string; x?: number; y?: number; visible?: boolean }) => {
			bridge.guestShareCursor?.({ surface: "design", ...payload, name: guestNameRef.current });
		},
		[],
	);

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
				{snapshot && state.status === "live" ? (
					<div className="flex items-center gap-1">
						<Button
							variant={sidePane === "canvas" ? "secondary" : "ghost"}
							size="xs"
							onClick={() => setSidePane((p) => (p === "canvas" ? null : "canvas"))}
						>
							<SparklesIcon data-icon="inline-start" />
							<span>Canvas</span>
							{canvasState?.items.length ? <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-[10px]">{canvasState.items.length}</Badge> : null}
						</Button>
						<Button
							variant={sidePane === "design" ? "secondary" : "ghost"}
							size="xs"
							onClick={() => setSidePane((p) => (p === "design" ? null : "design"))}
						>
							<LayersIcon data-icon="inline-start" />
							<span>Design</span>
						</Button>
					</div>
				) : null}
				{state.status === "live" ? (
					<Badge variant="outline" className="shrink-0 gap-1.5 text-xs font-normal text-muted-foreground">
						<span className="size-1.5 rounded-full bg-add" aria-hidden="true" />
						<span>Live</span>
						<span className="hidden sm:inline">· Encrypted</span>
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
								{state.message || "This share link is invalid, expired, or has been revoked. Ask the owner for a new link."}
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
										: "Establishing an end-to-end encrypted connection.")}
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
				<div className="flex min-h-0 flex-1 overflow-hidden">
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
												snapshot.turns.map((turn) => (
													<GuestTurnView
														key={turn.taskId}
														turn={turn}
														myShareId={snapshot.shareId}
														hostName={snapshot.hostName}
														agentInfo={snapshot.agent}
														canChat={canChat}
														seenReceipt={
															canChat && turn.taskId === lastMyTaskId
																? { seenBy: otherSeenList.filter((s) => s.taskId >= turn.taskId).map((s) => s.who) }
																: undefined
														}
													/>
												))
											)}
										</ChatScrollContent>
									</ChatScrollViewport>
									<ChatScrollButton />
								</ChatScrollArea>
							</LightboxGalleryProvider>
						</ChatScrollProvider>
						{canChat && typeof bridge.guestSharePost === "function" ? (
							<GuestComposer
								snapshot={snapshot}
								online={state.status === "live"}
								typers={otherTypers}
								workingAgents={workingAgents}
								onDisplayNameChange={(n) => {
									guestNameRef.current = n;
								}}
							/>
						) : (
							<GuestDisabledComposer snapshot={snapshot} />
						)}
					</div>
					{sidePane && webCanvasTransport ? (
						<aside className="flex min-h-0 w-[min(52vw,680px)] shrink-0 flex-col border-l bg-background max-md:fixed max-md:inset-0 max-md:z-40 max-md:w-full">
							{sidePane === "canvas" ? (
								<CanvasSurface
									transport={webCanvasTransport}
									externalState={canvasState}
									externalDocEvent={canvasEvent}
									externalCursors={cursors}
								/>
							) : (
								<SharedDesignView
									fetchDesign={fetchWebDesign}
									sendCursor={sendWebDesignCursor}
									externalSnapshot={designSnapshot}
									cursors={cursors}
									myActorId={`guest:${snapshot.shareId}`}
								/>
							)}
						</aside>
					) : null}
				</div>
			)}
		</div>
	);
}
