// Live Guest Tab (`tab.kind === "live-share"`): renders a P2P-shared conversation hosted on
// another Pine ("viewer" read-only or "chat" with unlocked guest composer and editable display name).
import { ArrowUpIcon, CheckCheckIcon, CheckIcon, CircleCheckIcon, CircleHelpIcon, CircleIcon, CircleXIcon, ClipboardListIcon, FilmIcon, ListChecksIcon, LogOutIcon, PencilIcon, PlusIcon, RadioIcon, RefreshCwIcon, ShieldCheckIcon, SparklesIcon, StickyNoteIcon, UsersIcon, XIcon } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { type A2AAgentCard, api, media, type RoomAgentInfo } from "./api.ts";
import type { GuestShareEntry, GuestShareTurn } from "./bridge.ts";
import { formatJoinNotice } from "./event-format.ts";
import { GUEST_MEDIA_ACCEPT, guestMediaKind, LinkedText, Markdown, MAX_GUEST_MEDIA_BYTES, SharedMedia } from "./markdown.tsx";
import { mediaKind, store, type Tab, useModel } from "./model.ts";
import { oneLine, plural, submitsOnEnter, took } from "./text.ts";
import { extractMentionedHandles, matchRoomAgent, parseAddressedMention, slugifyOwner } from "../../src/live-links.ts";
import { type BoardMentionBoard, type BoardMentionItem, boardMentionToken, boardMentionValue, formatBoardItemMentionAbout, formatBoardMentionAbout, matchBoardItemsForMention, matchBoardsForMention, parseBoardMentionQuery } from "../../src/board-mentions.ts";

const MAX_GUEST_ATTACHMENTS = 4;

interface PendingGuestMedia {
	id: string;
	kind: "image" | "video";
	name: string;
	previewUrl: string;
	dataBase64: string;
}

function readMediaBase64(file: File): Promise<string> {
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
	const connecting = s.liveShareConnecting.has(shareId);
	const connectError = s.liveShareErrors.get(shareId);

	const [draft, setDraft] = useState("");
	const [pendingMedia, setPendingMedia] = useState<PendingGuestMedia[]>([]);
	const [dragOver, setDragOver] = useState(false);
	const [inFlight, setInFlight] = useState(0);
	const [pickIdx, setPickIdx] = useState(0);
	const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
	const [editingName, setEditingName] = useState(false);
	const [nameDraft, setNameDraft] = useState(s.guestDisplayName);
	const [confirmLeave, setConfirmLeave] = useState(false);
	const [a2aCards, setA2ACards] = useState<A2AAgentCard[]>([]);
	const [remoteBoardItems, setRemoteBoardItems] = useState<Record<string, BoardMentionItem[]>>({});
	const remoteBoardFetchKeyRef = useRef("");
	const endRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const typingTimer = useRef<number | undefined>(undefined);
	const wasTyping = useRef(false);
	const pendingUrlsRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		const urls = pendingUrlsRef.current;
		return () => {
			for (const url of urls) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	const addFiles = async (files: Iterable<File>) => {
		const incoming: PendingGuestMedia[] = [];
		for (const file of files) {
			const kind = guestMediaKind(file);
			if (!kind) {
				store.flash(`Unsupported file type (${file.type || file.name}). Attach PNG, JPEG, GIF, WebP, MP4, WebM, or MOV.`, "warn", 4000);
				continue;
			}
			if (file.size === 0 || file.size > MAX_GUEST_MEDIA_BYTES) {
				store.flash(`${file.name} exceeds the 30 MB attachment limit.`, "warn", 4000);
				continue;
			}
			try {
				const dataBase64 = await readMediaBase64(file);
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
				store.flash(`Could not read ${file.name}.`, "warn", 4000);
			}
		}
		if (!incoming.length) return;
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
		setNameDraft(s.guestDisplayName);
	}, [s.guestDisplayName]);

	// Allow CodePanel > Participants hovercards and CodePanel > Board to insert @handle / @board#id mentions into this composer.
	useEffect(() => {
		if (!share) return;
		const onRoomMention = (event: Event) => {
			const detail = (event as CustomEvent<{ shareId?: string; handle?: string; token?: string }>).detail;
			if (!detail || detail.shareId !== share.id) return;
			const rawToken = detail.token?.trim() || (detail.handle ? `@${detail.handle}` : "");
			if (!rawToken) return;
			const prefix = `${rawToken} `;
			setDraft((prev) => (prev.startsWith(prefix) ? prev : prev.trim() ? `${prev.trimEnd()} ${prefix}` : prefix));
			requestAnimationFrame(() => inputRef.current?.focus());
		};
		window.addEventListener("pine:room-mention", onRoomMention);
		return () => window.removeEventListener("pine:room-mention", onRoomMention);
	}, [share?.id]);

	// Quietly discover opt-in A2A v1.0 AgentCards exposed by host agents in this shared room.
	useEffect(() => {
		if (!share || !share.online || share.revoked) {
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

	// Synchronized 0..N room boards for owner-peer shared rooms (`@board` / `@board:<name>#<id>` autocomplete), kept live via `share.board` pushes.
	const ownerRoomBoardsAvailable = Boolean(share && share.online && !share.revoked && share.role === "chat" && share.ownerRoom);
	const remoteBoardTick = share ? s.liveShareBoardTickOf(share.id) : 0;
	const remoteBoards: BoardMentionBoard[] =
		share && ownerRoomBoardsAvailable
			? s.liveShareBoardsOf(share.id).map((b) => ({ id: b.id, name: b.name, scope: "local" as const, counts: b.counts }))
			: [];
	useEffect(() => {
		if (!share || !ownerRoomBoardsAvailable) {
			setRemoteBoardItems({});
			remoteBoardFetchKeyRef.current = "";
			return;
		}
		if (!store.hasLiveShareBoards(share.id)) {
			void store.refreshLiveShareBoards(share.id);
		}
	}, [share?.id, ownerRoomBoardsAvailable]);
	useEffect(() => {
		setRemoteBoardItems({});
		remoteBoardFetchKeyRef.current = "";
	}, [share?.id, remoteBoardTick]);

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
		if (!share || !isActiveTab || !share.online || share.revoked || share.role !== "chat" || latestTaskId <= 0) return;
		store.sendLiveShareSeen(share.id, latestTaskId);
	}, [share?.id, share?.online, share?.revoked, share?.role, isActiveTab, latestTaskId]);

	// Relay typing status (throttled in store, auto-clears after 3.2 s idle).
	useEffect(() => {
		if (!share || !share.online || share.revoked || share.role !== "chat") {
			if (wasTyping.current && share) {
				wasTyping.current = false;
				store.sendLiveShareTyping(share.id, false);
			}
			return;
		}
		if (typingTimer.current !== undefined) window.clearTimeout(typingTimer.current);
		if (draft.trim()) {
			wasTyping.current = true;
			store.sendLiveShareTyping(share.id, true);
			typingTimer.current = window.setTimeout(() => {
				typingTimer.current = undefined;
				wasTyping.current = false;
				store.sendLiveShareTyping(share.id, false);
			}, 3200);
		} else if (wasTyping.current) {
			wasTyping.current = false;
			store.sendLiveShareTyping(share.id, false);
		}
		return () => {
			if (typingTimer.current !== undefined) {
				window.clearTimeout(typingTimer.current);
				typingTimer.current = undefined;
			}
		};
	}, [share?.id, share?.online, share?.revoked, share?.role, draft]);

	useEffect(
		() => () => {
			if (wasTyping.current && share) {
				wasTyping.current = false;
				store.sendLiveShareTyping(share.id, false);
			}
		},
		[share?.id],
	);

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
	const canChat = role === "chat" && !share.revoked;
	const online = share.online && !share.revoked;
	const displayName = s.guestDisplayName || "Guest";
	const myOwnerSlug = slugifyOwner(displayName);

	const roomAgents: RoomAgentInfo[] = snapshot?.agents?.length
		? snapshot.agents
		: [
				{
					id: agentInfo.id,
					handle: agentInfo.id,
					qualifiedHandle: `${agentInfo.id}:${slugifyOwner(hostName)}`,
					owner: "host",
					ownerName: hostName,
					online: true,
					color: agentInfo.color,
					initials: agentInfo.initials,
				},
			];

	const externalRoomAgents = roomAgents.filter((a) => !(a.owner === "guest" && a.grantId === share.grantId));
	const localMentionOptions = s.agents.map((a) => {
		const clashes = externalRoomAgents.some((r) => r.id.toLowerCase() === a.id.toLowerCase());
		const qualified = `${a.id}:${myOwnerSlug}`;
		return {
			kind: "local" as const,
			id: a.id,
			handle: clashes ? qualified : a.id,
			qualifiedHandle: qualified,
			color: a.color,
			initials: a.initials,
			main: a.main,
			alreadyInRoom: Boolean(share.broughtAgents?.includes(a.id)),
		};
	});

	type MentionChoice =
		| { kind: "room"; agent: RoomAgentInfo }
		| { kind: "local"; id: string; handle: string; qualifiedHandle: string; color?: string; initials?: string; main?: boolean; alreadyInRoom: boolean }
		| { kind: "board"; board: BoardMentionBoard; label: string; token: string; about: string }
		| { kind: "board-item"; item: BoardMentionItem; label: string; token: string; about: string };

	const mentionMatch = canChat && mentionDismissed !== draft ? /(?:^|\s)@([^\s@]*)$/.exec(draft) : null;
	const rawMentionAfterAt = mentionMatch ? mentionMatch[1] : null;
	const parsedBoardMention = rawMentionAfterAt !== null ? parseBoardMentionQuery(rawMentionAfterAt) : null;
	const mentionQuery = parsedBoardMention ? (parsedBoardMention.mode === "all" ? parsedBoardMention.query : parsedBoardMention.boardQuery) : null;

	// Lazily load matching board items when the user opens `@` / `#` autocomplete in an owner-peer room.
	useEffect(() => {
		if (!share || !ownerRoomBoardsAvailable || !parsedBoardMention) return;
		const wantItems = parsedBoardMention.mode === "items" || parsedBoardMention.query.length > 0;
		if (!wantItems || !remoteBoards.length) return;
		const matched = matchBoardsForMention(remoteBoards, parsedBoardMention).slice(0, 6);
		const targetBoards = matched.length ? matched : parsedBoardMention.mode === "all" ? remoteBoards.slice(0, 4) : [];
		if (!targetBoards.length) return;
		const key = `${share.id}:${remoteBoardTick}:${targetBoards.map((b) => b.name).join(",")}`;
		if (remoteBoardFetchKeyRef.current === key) return;
		remoteBoardFetchKeyRef.current = key;
		let cancelled = false;
		void Promise.all(
			targetBoards.map((b) =>
				api
					.remoteShareBoardRead(share.id, { board: b.name })
					.then((res) => ({ board: b, res }))
					.catch(() => undefined),
			),
		).then((reads) => {
			if (cancelled) return;
			setRemoteBoardItems((prev) => {
				const next = { ...prev };
				for (const entry of reads) {
					if (!entry) continue;
					const bName = entry.res.boardName ?? entry.board.name;
					next[bName] = (entry.res.items ?? []).map((it) => ({
						id: it.id,
						boardId: entry.res.boardId ?? entry.board.id,
						boardName: bName,
						kind: it.kind,
						text: it.text,
						state: it.state || undefined,
						holder: it.holder,
					}));
				}
				return next;
			});
		});
		return () => {
			cancelled = true;
		};
	}, [share?.id, ownerRoomBoardsAvailable, rawMentionAfterAt, remoteBoardTick, remoteBoards.length]);

	const matchedRemoteBoards =
		ownerRoomBoardsAvailable && parsedBoardMention ? matchBoardsForMention(remoteBoards, parsedBoardMention) : [];
	const candidateRemoteItems: BoardMentionItem[] = (() => {
		if (!ownerRoomBoardsAvailable || !parsedBoardMention) return [];
		const boardsToScan =
			parsedBoardMention.mode === "items"
				? matchedRemoteBoards
				: parsedBoardMention.query.length > 0
					? remoteBoards
					: [];
		const out: BoardMentionItem[] = [];
		for (const b of boardsToScan) {
			const list = remoteBoardItems[b.name];
			if (list?.length) out.push(...list);
		}
		return out;
	})();
	const matchedRemoteItems =
		ownerRoomBoardsAvailable && parsedBoardMention
			? matchBoardItemsForMention(candidateRemoteItems, parsedBoardMention, parsedBoardMention.mode === "items" ? 10 : 4)
			: [];

	const mentionChoices: MentionChoice[] = parsedBoardMention === null
		? []
		: parsedBoardMention.mode === "items"
			? matchedRemoteItems.map((item) => ({
					kind: "board-item" as const,
					item,
					label: boardMentionValue(item.boardName, item.id),
					token: boardMentionToken(item.boardName, item.id),
					about: formatBoardItemMentionAbout(item, { includeBoard: matchedRemoteBoards.length > 1 }),
				}))
			: [
					...externalRoomAgents
						.filter(
							(a) =>
								!mentionQuery ||
								a.handle.toLowerCase().includes(mentionQuery) ||
								a.qualifiedHandle.toLowerCase().includes(mentionQuery) ||
								a.ownerName.toLowerCase().includes(mentionQuery),
						)
						.map((agent) => ({ kind: "room" as const, agent })),
					...localMentionOptions
						.filter(
							(a) =>
								!mentionQuery ||
								a.handle.toLowerCase().includes(mentionQuery) ||
								a.qualifiedHandle.toLowerCase().includes(mentionQuery),
						),
					...matchedRemoteBoards.slice(0, 6).map((board) => ({
						kind: "board" as const,
						board,
						label: boardMentionValue(board.name),
						token: boardMentionToken(board.name),
						about: formatBoardMentionAbout(board, { remoteRoom: true }),
					})),
					...matchedRemoteItems.map((item) => ({
						kind: "board-item" as const,
						item,
						label: boardMentionValue(item.boardName, item.id),
						token: boardMentionToken(item.boardName, item.id),
						about: formatBoardItemMentionAbout(item, { includeBoard: remoteBoards.length > 1 }),
					})),
				];

	const chooseMention = (choice: MentionChoice) => {
		const token =
			choice.kind === "room"
				? `@${choice.agent.handle}`
				: choice.kind === "local"
					? `@${choice.handle}`
					: choice.token;
		setDraft((cur) => cur.replace(/(?:^|\s)@[^\s@]*$/, (m) => `${/^\s/.test(m) ? m[0] : ""}${token} `));
		setPickIdx(0);
		setMentionDismissed(null);
		inputRef.current?.focus();
	};

	const submit = () => {
		const clean = draft.trim();
		const queuedMedia = pendingMedia;
		if ((!clean && queuedMedia.length === 0) || !canChat || !online) return;
		if (wasTyping.current) {
			wasTyping.current = false;
			store.sendLiveShareTyping(share.id, false);
		}
		if (clean.startsWith("@") && queuedMedia.length === 0) {
			const multiMention = extractMentionedHandles(clean).length > 1;
			// 1. Explicit owner-qualified local agent (`@main:antoine`) or non-clashing local agent
			const localHandles = localMentionOptions.flatMap((a) => [a.qualifiedHandle, a.handle]);
			const matchedLocal = parseAddressedMention(clean, localHandles);
			const localOpt = matchedLocal
				? localMentionOptions.find(
						(a) =>
							a.qualifiedHandle.toLowerCase() === matchedLocal.handle.toLowerCase() ||
							a.handle.toLowerCase() === matchedLocal.handle.toLowerCase(),
					)
				: undefined;
			// Check if typed handle explicitly targeted an external room agent (`@dev:paul` or `@dev`)
			const matchedRoom = matchRoomAgent(clean, externalRoomAgents);

			if (localOpt && matchedLocal?.body && (!matchedRoom || matchedLocal.handle.includes(":"))) {
				setDraft("");
				setInFlight((n) => n + 1);
				const promptBody = multiMention ? clean : matchedLocal.body;
				void store.runLocalAgentInLiveShare(share.id, localOpt.id, promptBody).finally(() => setInFlight((n) => Math.max(0, n - 1)));
				return;
			}
			if (matchedRoom && matchedRoom.body) {
				setDraft("");
				setInFlight((n) => n + 1);
				const promptBody = multiMention ? clean : matchedRoom.body;
				void store
					.askLiveRoomAgent(share.id, matchedRoom.agent.id, promptBody, matchedRoom.agent.grantId)
					.finally(() => setInFlight((n) => Math.max(0, n - 1)));
				return;
			}
		}
		setDraft("");
		if (queuedMedia.length > 0) {
			setPendingMedia([]);
		}
		setInFlight((n) => n + 1);
		void (async () => {
			try {
				const uploadedRefs: string[] = [];
				for (const item of queuedMedia) {
					const up = await store.uploadLiveShareMedia(share.id, item.dataBase64);
					if (up?.ref) uploadedRefs.push(up.ref);
				}
				if (clean || uploadedRefs.length > 0) {
					await store.sendLiveShareMessage(share.id, clean, uploadedRefs);
				}
			} finally {
				for (const item of queuedMedia) {
					URL.revokeObjectURL(item.previewUrl);
					pendingUrlsRef.current.delete(item.previewUrl);
				}
				setInFlight((n) => Math.max(0, n - 1));
			}
		})();
	};

	const roomKey = `live:${share.id}`;
	const typers = s.typingInRoom(roomKey).filter((t) => t.grantId !== share.grantId);
	const workingAgents = s.workingAgentsInRoom(roomKey);
	const seenStates = s.seenInRoom(roomKey).filter((x) => x.grantId !== share.grantId);
	const lastMyTaskId = (() => {
		for (let i = turns.length - 1; i >= 0; i--) {
			const t = turns[i];
			if (t.kind === "guest" && t.participant?.grantId && t.participant.grantId === share.grantId) return t.taskId;
		}
		return undefined;
	})();

	const saveDisplayName = async () => {
		const clean = nameDraft.trim();
		setEditingName(false);
		if (!clean || clean === displayName) {
			setNameDraft(displayName);
			return;
		}
		await store.setGuestDisplayName(clean);
	};

	const insertMention = (handle: string) => {
		if (!canChat) return;
		setDraft((cur) => {
			const trimmed = cur.trimEnd();
			return trimmed ? `${trimmed} @${handle} ` : `@${handle} `;
		});
		setMentionDismissed(null);
		requestAnimationFrame(() => inputRef.current?.focus());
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
						variant={s.shown("code") && s.codeView === "canvas" ? "secondary" : "ghost"}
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
						variant={s.shown("code") && s.codeView === "participants" ? "secondary" : "ghost"}
						size="xs"
						data-slot="share-pill"
						data-action="live-share-participants-toggle"
						aria-expanded={s.shown("code") && s.codeView === "participants"}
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
							const hasToolEntries = turn.entries.some((e) => e.kind === "tool");
							const segments = s.toolCalls === "compact" ? [] : segmentLiveTurn(turn);
							const lastTextIndex = segments.reduce((last, seg, idx) => (seg.kind === "text" ? idx : last), -1);
							const showThinking = turn.status === "running" && !turn.silentStart && !answerText && !hasToolEntries && answerImages.length === 0;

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

									{hasToolEntries || answerImages.length > 0 || answerText || showThinking || turn.status === "failed" ? (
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
			<div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-3">
				{canChat ? (
					<div className="relative flex flex-col gap-1.5">
						{mentionChoices.length > 0 ? (
							<div
								role="listbox"
								aria-label="Mention an agent, board, or item"
								className="absolute right-0 bottom-full left-0 z-20 mb-1.5 max-h-56 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-xs shadow-md"
							>
								{mentionChoices.map((choice, i) => {
									const active = i === Math.min(pickIdx, mentionChoices.length - 1);
									if (choice.kind === "room") {
										const a = choice.agent;
										return (
											<button
												key={`room:${a.owner}:${a.grantId ?? ""}:${a.id}`}
												type="button"
												disabled={!a.online}
												onMouseDown={(e) => (e.preventDefault(), chooseMention(choice))}
												className={cn(
													"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors disabled:opacity-45",
													active ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
												)}
											>
												<AgentAvatar agent={{ id: a.id, color: a.color, initials: a.initials }} size="xs" className="ring-1 ring-border/70" />
												<span className="shrink-0 whitespace-nowrap font-medium">@{a.handle}</span>
												<span className="min-w-0 flex-1 truncate text-muted-foreground">
													{a.ownerName}&apos;s agent · {a.online ? "in room · sandboxed" : "offline"}
												</span>
											</button>
										);
									}
									if (choice.kind === "board") {
										return (
											<button
												key={`board:${choice.board.id}:${choice.label}`}
												type="button"
												onMouseDown={(e) => (e.preventDefault(), chooseMention(choice))}
												className={cn(
													"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
													active ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
												)}
											>
												<ClipboardListIcon className="size-3.5 shrink-0 text-primary" />
												<span className="shrink-0 whitespace-nowrap font-medium">@{choice.label}</span>
												<span className="min-w-0 flex-1 truncate text-muted-foreground">{choice.about}</span>
											</button>
										);
									}
									if (choice.kind === "board-item") {
										const it = choice.item;
										const icon =
											it.kind === "note" ? (
												<StickyNoteIcon className="size-3.5 shrink-0 text-muted-foreground" />
											) : it.state === "taken" ? (
												<Pulse label="In progress" className="size-2 shrink-0 bg-primary" />
											) : it.state === "done" ? (
												<CircleCheckIcon className="size-3.5 shrink-0 text-primary" />
											) : it.state === "failed" ? (
												<CircleXIcon className="size-3.5 shrink-0 text-destructive" />
											) : it.state === "blocked" ? (
												<CircleHelpIcon className="size-3.5 shrink-0 text-warn" />
											) : (
												<CircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
											);
										return (
											<button
												key={`board-item:${it.boardId ?? 0}:${it.id}`}
												type="button"
												onMouseDown={(e) => (e.preventDefault(), chooseMention(choice))}
												className={cn(
													"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
													active ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
												)}
											>
												{icon}
												<span className="shrink-0 whitespace-nowrap font-mono font-medium">@{choice.label}</span>
												<span className="min-w-0 flex-1 truncate text-muted-foreground">{choice.about}</span>
											</button>
										);
									}
									return (
										<button
											key={`local:${choice.id}`}
											type="button"
											onMouseDown={(e) => (e.preventDefault(), chooseMention(choice))}
											className={cn(
												"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
												active ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
											)}
										>
											<AgentAvatar agent={{ id: choice.id, color: choice.color, initials: choice.initials, main: choice.main }} size="xs" />
											<span className="shrink-0 whitespace-nowrap font-medium">@{choice.handle}</span>
											<span className="min-w-0 flex-1 truncate text-muted-foreground">
												{choice.alreadyInRoom ? "Your agent · in room" : "Your agent · invite into room"}
											</span>
										</button>
									);
								})}
							</div>
						) : null}
						{typers.length > 0 || workingAgents.length > 0 || activeA2ATasks.length > 0 ? (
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
								{activeA2ATasks.map((task) => (
									<span key={task.id} className="inline-flex items-center gap-1.5">
										<Spinner className="size-3" />
										<span className="truncate">Task {task.id.slice(0, 8)} running…</span>
										<button
											type="button"
											className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
											onClick={() => {
												void store.attempt(() => api.remoteShareA2ACancel(share.id, task.id)).then((updated) => {
													if (updated) store.upsertLiveShareA2ATask(share.id, updated);
												});
											}}
										>
											Cancel
										</button>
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
							className={cn("rounded-xl bg-muted/30 transition-colors", dragOver && "ring-2 ring-info/60")}
							onDragOver={(e) => {
								if (!online) return;
								e.preventDefault();
								setDragOver(true);
							}}
							onDragLeave={() => setDragOver(false)}
							onDrop={(e) => {
								e.preventDefault();
								setDragOver(false);
								if (!online) return;
								const files = Array.from(e.dataTransfer.files ?? []);
								if (files.length) void addFiles(files);
							}}
						>
							{pendingMedia.length > 0 ? (
								<div className="flex flex-wrap gap-2 px-3 pt-2.5">
									{pendingMedia.map((item) => (
										<div key={item.id} className="group relative size-14 overflow-hidden rounded-lg border border-border/70 bg-background">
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
										? `Message room · @ to invite or address agents`
										: `${hostName} is offline — reconnect to send`
								}
								className="max-h-40 p-3 leading-snug"
								onChange={(e) => {
									setDraft(e.target.value);
									setPickIdx(0);
									setMentionDismissed(null);
								}}
								onPaste={(e) => {
									if (!online) return;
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
											chooseMention(mentionChoices[Math.min(pickIdx, mentionChoices.length - 1)]);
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
							<InputGroupAddon align="block-end" className="justify-between px-2.5 pb-2">
								<div className="flex min-w-0 items-center gap-1.5">
									<InputGroupButton
										size="icon-sm"
										variant="ghost"
										className="shrink-0 rounded-full"
										disabled={!online || pendingMedia.length >= MAX_GUEST_ATTACHMENTS}
										aria-label="Attach image or video"
										title="Attach image or video (PNG, JPEG, GIF, WebP, MP4, WebM, MOV)"
										onClick={() => fileInputRef.current?.click()}
									>
										<PlusIcon className="size-4" />
									</InputGroupButton>
									<span className="truncate text-[11px] text-muted-foreground">
										Type @ to invite your agents or address any agent directly.
									</span>
								</div>
								<InputGroupButton
									size="icon-sm"
									variant={(draft.trim() || pendingMedia.length > 0) && online ? "default" : "ghost"}
									className="rounded-full"
									disabled={(!draft.trim() && pendingMedia.length === 0) || !online}
									aria-label="Send message"
									onClick={() => submit()}
								>
									{inFlight > 0 && !draft.trim() && pendingMedia.length === 0 ? <Spinner /> : <ArrowUpIcon />}
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<div className="flex items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
							<div className="flex min-w-0 items-center gap-1.5">
								<span className={cn("size-1.5 shrink-0 rounded-full", online ? "bg-add" : "bg-muted-foreground/45")} aria-hidden="true" />
								<span className="truncate">
									{online ? `Hosted on ${hostName} · End-to-end encrypted` : `${hostName} is offline`}
								</span>
								{!online && !connecting ? (
									<button
										type="button"
										className="text-info hover:underline"
										onClick={() => void store.connectLiveShare(share.id)}
									>
										Reconnect
									</button>
								) : connecting ? (
									<span>Reconnecting…</span>
								) : null}
							</div>
							<div className="flex shrink-0 items-center gap-1">
								{editingName ? (
									<form
										className="flex items-center gap-1"
										onSubmit={(e) => {
											e.preventDefault();
											void saveDisplayName();
										}}
									>
										<Input
											value={nameDraft}
											onChange={(e) => setNameDraft(e.target.value)}
											onBlur={() => void saveDisplayName()}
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
										className="rounded px-1 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
										title="Click to change your display name"
										onClick={() => setEditingName(true)}
									>
										as <span className="font-medium text-foreground/80">{displayName}</span>
									</button>
								)}
							</div>
						</div>
					</div>
				) : (
					<div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
						<span className="inline-flex items-center gap-1.5 truncate">
							<span className={cn("size-1.5 shrink-0 rounded-full", online ? "bg-add" : "bg-muted-foreground/45")} aria-hidden="true" />
							<span className="truncate">
								{share.revoked
									? `Revoked by ${hostName}`
									: online
										? `Read-only live view · Hosted on ${hostName} · End-to-end encrypted`
										: `${hostName} is offline`}
							</span>
						</span>
						{!online && !share.revoked ? (
							<Button variant="ghost" size="xs" disabled={connecting} onClick={() => void store.connectLiveShare(share.id)}>
								{connecting ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
								Reconnect
							</Button>
						) : null}
					</div>
				)}
			</div>
			</div>
		</div>
	);
}
