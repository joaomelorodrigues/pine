// Live Guest Tab (`tab.kind === "live-share"`): renders a P2P-shared conversation hosted on
// another Pine ("viewer" read-only or "chat" with unlocked guest composer and editable display name).
import { CheckCheckIcon, CheckIcon, ListChecksIcon, LogOutIcon, RadioIcon, RefreshCwIcon, ShieldCheckIcon, SparklesIcon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agent-avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EventRow } from "@/components/event-row";
import { LightboxGalleryProvider, LightboxGroupProvider } from "@/components/image-lightbox";
import { a2aCardToProfileFields, ParticipantAvatar, ParticipantHovercard, type ParticipantProfile } from "@/components/participant-hovercard";
import { buildLiveShareParticipants } from "@/components/participants-panel";
import { Pulse, STEPPED_TRACE_TITLE as STEPPED } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { shareRoleCanChat } from "../../src/live-links.ts";
import { TurnArtifactsList } from "./ArtifactsView.tsx";
import { type A2AAgentCard, api, media } from "./api.ts";
import type { GuestShareEntry, GuestShareTurn } from "./bridge.ts";
import { formatJoinNotice } from "./event-format.ts";
import { GuestSurfaceView } from "./GuestSurfaceView.tsx";
import { LiveShareComposer } from "./LiveShareComposer.tsx";
import { LinkedText, Markdown, SharedMedia } from "./markdown.tsx";
import { mediaKind, store, type Tab, useModel } from "./model.ts";
import { oneLine, plural, took } from "./text.ts";

function HostInitial({ name }: { name: string }) {
	return (
		<span
			className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-secondary text-xs font-semibold text-secondary-foreground ring-1 ring-border/70"
			aria-hidden="true"
		>
			{name.slice(0, 1).toUpperCase()}
		</span>
	);
}

type LiveTurnSegment = { kind: "tools"; entries: GuestShareEntry[] } | { kind: "text"; text: string };

function segmentLiveTurn(turn: GuestShareTurn): LiveTurnSegment[] {
	const segments: LiveTurnSegment[] = [];
	let tools: GuestShareEntry[] = [];
	const flushTools = () => {
		if (tools.length) {
			segments.push({ kind: "tools", entries: tools });
			tools = [];
		}
	};
	for (const entry of turn.entries) {
		if (entry.kind === "text") {
			const text = entry.text ?? "";
			if (!text.trim()) continue;
			flushTools();
			const prev = segments[segments.length - 1];
			if (prev && prev.kind === "text") prev.text += text;
			else segments.push({ kind: "text", text });
		} else if (entry.kind === "tool") {
			tools.push(entry);
		}
	}
	flushTools();
	if (turn.answer && !segments.some((seg) => seg.kind === "text" && seg.text.trim())) {
		segments.push({ kind: "text", text: turn.answer });
	}
	return segments;
}

function TurnTools({ shareId, entries }: { shareId: string; entries: GuestShareEntry[] }) {
	const [open, setOpen] = useState(false);
	const tools = entries.filter((e) => e.kind === "tool");
	if (!tools.length) return null;
	const running = tools.find((t) => t.ok === undefined);
	const totalMs = tools.reduce((sum, t) => sum + (t.ms ?? 0), 0);
	const summary = running
		? `${running.tool ?? "tool"}${running.subject ? ` ${oneLine(running.subject)}` : ""}`
		: plural(tools.length, "tool call");
	const toolImages = tools.flatMap((t) => t.images ?? []);
	return (
		<>
			<Trace>
				<TraceCollapsible open={open} onOpenChange={setOpen}>
					<TraceCollapsibleTrigger>
						<TraceLine status={running ? "running" : undefined}>
							<TraceIcon>{running ? <Pulse /> : <ListChecksIcon />}</TraceIcon>
							<TraceTitle className={STEPPED} title={summary}>
								{summary}
							</TraceTitle>
							{running ? (
								<TraceDescription className="whitespace-nowrap text-muted-foreground">live</TraceDescription>
							) : totalMs > 0 ? (
								<TraceDescription className="whitespace-nowrap text-muted-foreground">{took(totalMs)}</TraceDescription>
							) : null}
						</TraceLine>
					</TraceCollapsibleTrigger>
					<TraceCollapsibleContent>
						<Trace>
							{tools.map((t, i) => {
								const status = t.ok === undefined ? "running" : t.ok === false ? "error" : undefined;
								const subject = t.subject ? oneLine(t.subject) : "";
								const toolName = t.tool ?? "tool";
								return (
									<TraceLine key={`${toolName}:${i}`} status={status}>
										<TraceIcon>
											{t.ok === undefined ? (
												<Pulse />
											) : t.ok === false ? (
												<XIcon className="text-destructive" />
											) : (
												<CheckIcon />
											)}
										</TraceIcon>
										<TraceTitle className={cn("font-mono", STEPPED)} title={subject ? `${toolName} ${subject}` : toolName}>
											<span data-tool>{toolName}</span>
											{subject ? ` ${subject}` : null}
										</TraceTitle>
										{t.ms !== undefined ? <TraceDescription className="whitespace-nowrap text-muted-foreground">{took(t.ms)}</TraceDescription> : null}
									</TraceLine>
								);
							})}
						</Trace>
					</TraceCollapsibleContent>
				</TraceCollapsible>
			</Trace>
			{toolImages.length > 0 ? (
				<div className="flex flex-wrap gap-2">
					{toolImages.map((ref) => (
						<SharedMedia key={ref} src={media.remoteShare(shareId, ref)} kind={mediaKind(ref)} alt="Shared tool media" ariaLabel="Enlarge image" />
					))}
				</div>
			) : null}
		</>
	);
}

export function LiveShareTab({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);
	const shareId = tab.liveShareId ?? tab.session;
	const share = s.remoteShareOf(shareId);
	const snapshot = s.liveShareSnapshots.get(shareId) ?? share?.snapshot;
	const standaloneTarget = share?.target ?? snapshot?.target;
	const connecting = s.liveShareConnecting.has(shareId);
	const connectError = s.liveShareErrors.get(shareId);

	const [editingName, setEditingName] = useState(false);
	const [confirmLeave, setConfirmLeave] = useState(false);
	const [a2aCards, setA2ACards] = useState<A2AAgentCard[]>([]);
	const endRef = useRef<HTMLDivElement>(null);

	// Quietly discover opt-in A2A v1.0 AgentCards exposed by host agents in this shared room.
	useEffect(() => {
		if (!share || !share.online || share.revoked || standaloneTarget) {
			setA2ACards([]);
			return;
		}
		let cancelled = false;
		void api
			.remoteShareA2ACards(share.id)
			.then((res) => {
				if (cancelled) return;
				const list = Array.isArray(res?.cards) ? res.cards : [];
				setA2ACards(list);
			})
			.catch(() => {
				if (!cancelled) setA2ACards([]);
			});
		return () => {
			cancelled = true;
		};
	}, [share?.id, share?.online, share?.revoked]);

	const turns: GuestShareTurn[] = snapshot?.turns ?? [];
	const turnCount = turns.length;
	const lastAnswerLen = turns.at(-1)?.answer?.length ?? 0;
	const latestTaskId = turns.reduce((max, t) => (t.taskId > max ? t.taskId : max), 0);
	const isActiveTab = s.active === tab;

	useEffect(() => {
		endRef.current?.scrollIntoView({ block: "end" });
	}, [turnCount, lastAnswerLen]);

	// Send read receipt when viewing the latest turns while online in a chat room.
	useEffect(() => {
		if (!share || standaloneTarget || !isActiveTab || !share.online || share.revoked || !shareRoleCanChat(share.role) || latestTaskId <= 0) return;
		store.sendLiveShareSeen(share.id, latestTaskId);
	}, [share?.id, share?.online, share?.revoked, share?.role, standaloneTarget, isActiveTab, latestTaskId]);

	if (share && standaloneTarget) {
		return <GuestSurfaceView mode="desktop" tab={tab} share={share} />;
	}

	if (!share) {
		if (s.liveShareJoining.has(shareId)) {
			return (
				<div data-slot="live-share-tab" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
					<div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4">
						<Breadcrumb className="min-w-0">
							<BreadcrumbList className="flex-nowrap">
								<BreadcrumbItem className="min-w-0">
									<span className="inline-flex items-center gap-1.5 truncate text-xs text-muted-foreground">
										<RadioIcon className="size-3.5 shrink-0 text-info" />
										<span className="truncate">Shared chat</span>
									</span>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
								<BreadcrumbItem className="min-w-0">
									<BreadcrumbPage className="truncate text-xs font-medium">Joining…</BreadcrumbPage>
								</BreadcrumbItem>
							</BreadcrumbList>
						</Breadcrumb>
					</div>
					<div className="flex flex-1 items-center justify-center p-6">
						<Empty>
							<EmptyHeader>
								<EmptyMedia variant="icon"><Spinner /></EmptyMedia>
								<EmptyTitle>Joining shared chat…</EmptyTitle>
								<EmptyDescription>Connecting to the host…</EmptyDescription>
							</EmptyHeader>
						</Empty>
					</div>
				</div>
			);
		}
		return (
			<div className="flex flex-1 items-center justify-center p-6">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon"><RadioIcon /></EmptyMedia>
						<EmptyTitle>Live reference closed</EmptyTitle>
						<EmptyDescription>This shared conversation is no longer saved on this Pine.</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button variant="outline" size="sm" onClick={() => store.closeTab(tab)}>Close tab</Button>
					</EmptyContent>
				</Empty>
			</div>
		);
	}

	const hostName = snapshot?.hostName || share.hostName;
	const title = snapshot?.title || share.title;
	const agentInfo = snapshot?.agent ?? {
		id: share.remoteAgent,
		color: share.agentMeta?.color,
		initials: share.agentMeta?.initials,
	};
	const role = snapshot?.role ?? share.role;
	const canChat = shareRoleCanChat(role) && !share.revoked;
	const online = share.online && !share.revoked;
	const displayName = s.guestDisplayName || "Guest";

	const roomKey = `live:${share.id}`;
	const workingAgents = s.workingAgentsInRoom(roomKey);
	const seenStates = s.seenInRoom(roomKey).filter((x) => x.grantId !== share.grantId);
	const lastMyTaskId = (() => {
		for (let i = turns.length - 1; i >= 0; i--) {
			const t = turns[i];
			if (t.kind === "guest" && t.participant?.grantId && t.participant.grantId === share.grantId) return t.taskId;
		}
		return undefined;
	})();

	const insertMention = (handle: string) => {
		if (!canChat) return;
		window.dispatchEvent(new CustomEvent("pine:room-mention", { detail: { shareId: share.id, handle } }));
	};

	const a2aTasks = s.liveShareA2ATasksOf(share.id);
	const activeA2ATasks = a2aTasks.filter(
		(t) => t.status.state === "TASK_STATE_SUBMITTED" || t.status.state === "TASK_STATE_WORKING",
	);

	const {
		participants,
		hostProfile,
		otherHumans: otherHumanMap,
		agentProfileMap,
		a2aCardByAgent,
	} = buildLiveShareParticipants({
		share,
		snapshot,
		displayName,
		canChat,
		online,
		a2aCards,
		workingAgents,
		onEditName: () => setEditingName(true),
		onMention: insertMention,
		onClone: () => store.openSettings("agents"),
	});

	const profileForSpeaker = (turn: GuestShareTurn): ParticipantProfile => {
		const responder = turn.responder;
		if (!responder) {
			return agentProfileMap.get(`host::${agentInfo.id}`) ?? agentProfileMap.get(`by-id:${agentInfo.id}`) ?? {
				id: `agent:host:${agentInfo.id}`,
				name: agentInfo.id,
				handle: agentInfo.id,
				avatar: agentInfo,
				online,
				roleLabel: `${hostName}'s agent`,
				hostLabel: hostName,
				...a2aCardToProfileFields(a2aCardByAgent.get(agentInfo.id)),
			};
		}
		const exact =
			responder.kind === "remote-agent"
				? agentProfileMap.get(`guest:${responder.grantId ?? ""}:${responder.name}`)
				: agentProfileMap.get(`host::${responder.name}`);
		if (exact) return exact;
		const isMyBot = responder.kind === "remote-agent" && responder.grantId === share.grantId;
		const localMatch = isMyBot ? s.agent(responder.name) : undefined;
		const ownerLabel = responder.kind === "remote-agent" ? (responder.hostName || hostName) : hostName;
		return {
			id: `agent:${responder.grantId ?? "host"}:${responder.name}`,
			name: responder.name,
			handle: responder.name,
			avatar: {
				id: responder.name,
				color: responder.color ?? localMatch?.color,
				initials: responder.initials ?? localMatch?.initials,
				main: isMyBot && Boolean(localMatch?.main),
			},
			online,
			roleLabel: isMyBot ? "Your agent" : `${ownerLabel}'s agent`,
			hostLabel: ownerLabel,
			meta: responder.sandboxed ? ["Sandboxed"] : undefined,
			...a2aCardToProfileFields(responder.kind !== "remote-agent" ? a2aCardByAgent.get(responder.name) : undefined),
		};
	};

	const onlineParticipantsCount = participants.filter((p) => p.online !== false).length;

	return (
		<div data-slot="live-share-tab" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
			{/* Header bar */}
			<div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4">
				<Breadcrumb className="min-w-0">
					<BreadcrumbList className="flex-nowrap">
						<BreadcrumbItem className="min-w-0">
							<span className="inline-flex items-center gap-1.5 truncate text-xs text-muted-foreground">
								<RadioIcon className="size-3.5 shrink-0 text-info" />
								<span className="truncate">{hostName}</span>
							</span>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem className="min-w-0">
							<BreadcrumbPage className="truncate text-xs font-medium">{title}</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>

				<div className="flex shrink-0 items-center gap-1.5">
					<Button
						variant={s.isCodeTabVisible("canvas") ? "secondary" : "ghost"}
						size="xs"
						onClick={() => {
							if (s.shown("code") && s.codeView === "canvas") store.close("code");
							else {
								store.setCodeView("canvas");
								if (!s.shown("code")) store.open("code");
							}
						}}
					>
						<SparklesIcon data-icon="inline-start" />
						Canvas
						{snapshot?.canvas?.items.length ? <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-[10px]">{snapshot.canvas.items.length}</Badge> : null}
					</Button>
					<Button
						variant={s.isCodeTabVisible("participants") ? "secondary" : "ghost"}
						size="xs"
						data-slot="share-pill"
						data-action="live-share-participants-toggle"
						aria-expanded={s.isCodeTabVisible("participants")}
						aria-label={`Participants (${participants.length})`}
						onClick={() => store.toggleParticipants()}
						className="h-6 shrink-0 gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2 text-xs text-muted-foreground hover:text-foreground"
					>
						<span className="flex items-center gap-0.5">
							{participants.slice(0, 3).map((p) => (
								<ParticipantAvatar key={p.id} avatar={p.avatar} name={p.name} size="xs" />
							))}
						</span>
						<span className={cn("size-1.5 rounded-full", online ? "bg-add" : "bg-muted-foreground/45")} aria-hidden="true" />
						<span className="hidden items-center gap-1 @sm:inline-flex">
							<UsersIcon className="size-3" aria-hidden="true" />
							<span className="tabular-nums">{onlineParticipantsCount}</span>
						</span>
						<span className="tabular-nums @sm:hidden">{onlineParticipantsCount}</span>
						{activeA2ATasks.length > 0 ? <Spinner className="size-2.5" /> : null}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						className="text-muted-foreground hover:text-destructive"
						onClick={() => (share.revoked ? void store.leaveLiveShare(share.id) : setConfirmLeave(true))}
					>
						<LogOutIcon data-icon="inline-start" />
						Leave
					</Button>
					<ConfirmDialog
						open={confirmLeave}
						onOpenChange={setConfirmLeave}
						title={`Leave ${title}?`}
						description={`You'll disconnect from ${hostName}'s shared chat and remove it from your sidebar. You can rejoin with the same link unless ${hostName} revokes access.`}
						confirmLabel="Leave"
						confirmAction="leave-live-share"
						onConfirm={() => void store.leaveLiveShare(share.id)}
					/>
				</div>
			</div>

			{/* Main body: clean chat stream (Participants lives in CodePanel > Participants) */}
			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
			{/* Transcript */}
			<LightboxGalleryProvider>
			<ScrollArea className="min-h-0 flex-1">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-6">
					<Marker variant="separator" className="justify-center text-xs">
						<span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground">
							<RadioIcon className="size-3 text-info" aria-hidden="true" />
							<MarkerContent>
								Joined {hostName}&apos;s chat · End-to-end encrypted
							</MarkerContent>
						</span>
					</Marker>

					{share.revoked ? (
						<Empty className="my-8">
							<EmptyHeader>
								<EmptyMedia variant="icon"><RadioIcon /></EmptyMedia>
								<EmptyTitle>Access revoked</EmptyTitle>
								<EmptyDescription>{hostName} stopped sharing this conversation.</EmptyDescription>
							</EmptyHeader>
							<EmptyContent>
								<Button variant="outline" size="sm" onClick={() => void store.leaveLiveShare(share.id)}>Remove</Button>
							</EmptyContent>
						</Empty>
					) : !snapshot && connecting ? (
						<div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
							<Spinner />
							<span>Connecting to {hostName}…</span>
						</div>
					) : !snapshot && !online ? (
						<Empty className="my-8">
							<EmptyHeader>
								<EmptyMedia variant="icon"><RadioIcon /></EmptyMedia>
								<EmptyTitle>{hostName} is offline</EmptyTitle>
								<EmptyDescription>
									{connectError || "Reconnect when the host Pine is back online."}
								</EmptyDescription>
							</EmptyHeader>
							<EmptyContent>
								<Button variant="outline" size="sm" onClick={() => void store.connectLiveShare(share.id)}>
									<RefreshCwIcon data-icon="inline-start" />
									Reconnect
								</Button>
							</EmptyContent>
						</Empty>
					) : (
						turns.map((turn) => {
							if (turn.kind === "join" && turn.joinEvent) {
								const notice = formatJoinNotice(turn.joinEvent);
								return <EventRow key={`j:${turn.taskId}`} label={notice.label} body={notice.body} meta={notice.meta} pine at={turn.at} />;
							}
							if (turn.kind === "notice" && turn.notice) {
								return <EventRow key={`n:${turn.taskId}`} label={turn.notice.label} body={turn.notice.body} meta={turn.notice.meta} pine at={turn.at} />;
							}

							if (turn.kind === "guest") {
								const isMe = Boolean(turn.participant?.grantId && turn.participant.grantId === share.grantId);
								const senderName = turn.participant?.name ?? "Guest";
								if (isMe) {
									const isLastMine = turn.taskId === lastMyTaskId;
									const seenBy = isLastMine ? seenStates.filter((x) => x.taskId >= turn.taskId).map((x) => x.who) : [];
									return (
										<LightboxGroupProvider key={`g:${turn.taskId}`} groupId={`live:${share.id}:g:${turn.taskId}`}>
											<Message align="end">
												<MessageContent>
													{turn.prompt ? (
														<Bubble align="end" variant="muted">
															<BubbleContent className="whitespace-pre-wrap select-text">
																<LinkedText text={turn.prompt} />
															</BubbleContent>
														</Bubble>
													) : null}
													{turn.images.length > 0 ? (
														<div className="flex flex-wrap justify-end gap-2 pt-1">
															{turn.images.map((ref) => (
																<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Attached media" ariaLabel="Enlarge image" />
															))}
														</div>
													) : null}
													{isLastMine ? (
														<MessageFooter className="justify-end gap-1 px-0 text-[11px] text-muted-foreground">
															{seenBy.length > 0 ? (
																<>
																	<CheckCheckIcon className="size-3.5 text-info" aria-hidden="true" />
																	<span>Seen by {seenBy.join(", ")}</span>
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
										</LightboxGroupProvider>
									);
								}
								const guestProfile =
									otherHumanMap.get(`guest:${turn.participant?.grantId || senderName}`) ?? {
										id: `guest:${turn.participant?.grantId || senderName}`,
										name: senderName,
										avatar: { id: senderName, neutral: true },
										online,
										roleLabel: "Guest",
									};
								return (
									<LightboxGroupProvider key={`g:${turn.taskId}`} groupId={`live:${share.id}:g:${turn.taskId}`}>
										<Message align="start">
											<MessageContent>
												<MessageHeader className="flex items-center gap-2">
													<ParticipantHovercard profile={guestProfile} side="right" align="start">
														<HostInitial name={senderName} />
													</ParticipantHovercard>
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
												{turn.images.length > 0 ? (
													<div className="flex flex-wrap gap-2 pt-1">
														{turn.images.map((ref) => (
															<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Attached media" ariaLabel="Enlarge image" />
														))}
													</div>
												) : null}
											</MessageContent>
										</Message>
									</LightboxGroupProvider>
								);
							}

							if (turn.kind === "room") {
								return (
									<LightboxGroupProvider key={`r:${turn.taskId}`} groupId={`live:${share.id}:r:${turn.taskId}`}>
										<Message align="start">
											<MessageContent>
												<MessageHeader className="flex items-center gap-2">
													<ParticipantHovercard profile={hostProfile} side="right" align="start">
														<HostInitial name={hostName} />
													</ParticipantHovercard>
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
												{turn.images.length > 0 ? (
													<div className="flex flex-wrap gap-2 pt-1">
														{turn.images.map((ref) => (
															<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Attached media" ariaLabel="Enlarge image" />
														))}
													</div>
												) : null}
											</MessageContent>
										</Message>
									</LightboxGroupProvider>
								);
							}

							const responder = turn.responder;
							const isMyBot = responder?.kind === "remote-agent" && responder.grantId === share.grantId;
							const localMatch = isMyBot ? s.agent(responder.name) : undefined;
							const speakerAvatar = responder
								? {
										id: responder.name,
										color: responder.color ?? localMatch?.color,
										initials: responder.initials ?? localMatch?.initials,
										main: isMyBot && Boolean(localMatch?.main),
									}
								: agentInfo;
							const speakerName = responder?.name ?? agentInfo.id;
							const ownerLabel = responder?.kind === "remote-agent" ? (responder.hostName || hostName) : hostName;
							const textEntries = turn.entries.filter((e) => e.kind === "text" && e.text).map((e) => e.text!).join("");
							const answerText = turn.answer || textEntries;
							const answerImages = turn.answerImages ?? [];
							const turnArtifacts = turn.artifacts ?? [];
							const hasToolEntries = turn.entries.some((e) => e.kind === "tool");
							const segments = s.toolCalls === "compact" ? [] : segmentLiveTurn(turn);
							const lastTextIndex = segments.reduce((last, seg, idx) => (seg.kind === "text" ? idx : last), -1);
							const showThinking = turn.status === "running" && !turn.silentStart && !answerText && !hasToolEntries && answerImages.length === 0 && turnArtifacts.length === 0;

							const speakerProfile = profileForSpeaker(turn);
							return (
								<LightboxGroupProvider key={`t:${turn.taskId}`} groupId={`live:${share.id}:t:${turn.taskId}`}>
								<div className="flex flex-col gap-4">
									{turn.prompt || turn.images.length > 0 ? (
										<Message align="start">
											<MessageContent>
												<MessageHeader className="flex items-center gap-2">
													<ParticipantHovercard profile={hostProfile} side="right" align="start">
														<HostInitial name={hostName} />
													</ParticipantHovercard>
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
												{turn.images.length > 0 ? (
													<div className="flex flex-wrap gap-2 pt-1">
														{turn.images.map((ref) => (
															<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Attached media" ariaLabel="Enlarge image" />
														))}
													</div>
												) : null}
											</MessageContent>
										</Message>
									) : null}

									{hasToolEntries || answerImages.length > 0 || turnArtifacts.length > 0 || answerText || showThinking || turn.status === "failed" ? (
										<Message align="start">
											<MessageContent>
												<MessageHeader className="mb-1 flex items-center gap-2">
													<ParticipantHovercard profile={speakerProfile} side="right" align="start">
														<AgentAvatar
															agent={speakerAvatar}
															size="sm"
															className={!isMyBot ? "ring-1 ring-border/80 bg-secondary/70" : undefined}
														/>
													</ParticipantHovercard>
													<span className="font-medium text-foreground">{speakerName}</span>
													{isMyBot ? (
														<Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">
															Your agent
														</Badge>
													) : (
														<Badge variant="outline" className="h-5 gap-1 border-info/35 bg-info/5 px-1.5 text-[11px] font-normal text-foreground/80">
															<ShieldCheckIcon className="size-3 text-info" />
															<span>
																{ownerLabel}&apos;s agent{responder?.sandboxed ? " · sandboxed" : ""}
															</span>
														</Badge>
													)}
												</MessageHeader>
												<div className={cn("flex flex-col gap-2", !isMyBot && "border-l-2 border-info/55 pl-3.5")}>
													{s.toolCalls === "compact" ? (
														<>
															<TurnTools shareId={share.id} entries={turn.entries} />
															{answerImages.length > 0 ? (
																<div className="flex flex-wrap gap-2">
																	{answerImages.map((ref) => (
																		<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Generated media" ariaLabel="Enlarge generated image" />
																	))}
																</div>
															) : null}
															{answerText ? (
																<Markdown
																	text={answerText}
																	live={turn.status === "running"}
																	where={{ agent: speakerName, shareId: share.id, id: `live:${share.id}:${turn.taskId}` }}
																/>
															) : showThinking ? (
																<div className="flex items-center gap-2 text-xs text-muted-foreground">
																	<Pulse className="size-1.5" />
																	<span>Working…</span>
																</div>
															) : turn.status === "failed" ? (
																<div className="text-xs text-destructive">Failed{turn.error ? `: ${turn.error}` : ""}</div>
															) : null}
														</>
													) : (
														<>
															{segments.map((seg, idx) =>
																seg.kind === "tools" ? (
																	<TurnTools key={`tools:${idx}`} shareId={share.id} entries={seg.entries} />
																) : (
																	<div key={`text:${idx}`} className="flex flex-col gap-2">
																		{idx === lastTextIndex && answerImages.length > 0 ? (
																			<div className="flex flex-wrap gap-2">
																				{answerImages.map((ref) => (
																					<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Generated media" ariaLabel="Enlarge generated image" />
																				))}
																			</div>
																		) : null}
																		<Markdown
																			text={seg.text}
																			live={turn.status === "running" && idx === segments.length - 1}
																			where={{ agent: speakerName, shareId: share.id, id: `live:${share.id}:${turn.taskId}:${idx}` }}
																		/>
																	</div>
																),
															)}
															{lastTextIndex === -1 && answerImages.length > 0 ? (
																<div className="flex flex-wrap gap-2">
																	{answerImages.map((ref) => (
																		<SharedMedia key={ref} src={media.remoteShare(share.id, ref)} kind={mediaKind(ref)} alt="Generated media" ariaLabel="Enlarge generated image" />
																	))}
																</div>
															) : null}
															{showThinking ? (
																<div className="flex items-center gap-2 text-xs text-muted-foreground">
																	<Pulse className="size-1.5" />
																	<span>Working…</span>
																</div>
															) : lastTextIndex === -1 && turn.status === "failed" ? (
																<div className="text-xs text-destructive">Failed{turn.error ? `: ${turn.error}` : ""}</div>
															) : null}
														</>
													)}
													{turnArtifacts.length > 0 ? (
														<TurnArtifactsList
															artifacts={turnArtifacts}
															resolveUrl={(id, inline) => media.remoteShareArtifact(share.id, id, inline)}
															onOpenPanel={() => store.openArtifacts()}
														/>
													) : null}
												</div>
											</MessageContent>
										</Message>
									) : null}
								</div>
								</LightboxGroupProvider>
							);
						})
					)}
					<div ref={endRef} />
				</div>
			</ScrollArea>
			</LightboxGalleryProvider>

			{/* Guest composer / footer */}
			<LiveShareComposer
				tab={tab}
				share={share}
				snapshot={snapshot}
				hostName={hostName}
				agentInfo={agentInfo}
				canChat={canChat}
				online={online}
				connecting={connecting}
				displayName={displayName}
				editingName={editingName}
				onEditingNameChange={setEditingName}
			/>
			</div>
		</div>
	);
}
