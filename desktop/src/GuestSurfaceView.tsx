// Standalone P2P guest view for Canvas, Design, and Board shares (zero chat/conversation chrome).
// Shared between:
// 1. Web browser guests (inside opaque `sandbox="allow-scripts"` iframe via `bridge.onGuestShare`)
// 2. Pine Desktop live-share tabs (`tab.kind === "live-share"` when `share.target` is set)
import {
	CheckIcon,
	CircleCheckIcon,
	CircleHelpIcon,
	CircleIcon,
	CircleXIcon,
	ClipboardListIcon,
	DownloadIcon,
	EyeIcon,
	FileIcon,
	FilmIcon,
	GitForkIcon,
	HandIcon,
	HourglassIcon,
	ImageIcon,
	LayersIcon,
	Link2OffIcon,
	LogOutIcon,
	Maximize2Icon,
	MessageSquarePlusIcon,
	Minimize2Icon,
	MusicIcon,
	PencilIcon,
	PlusIcon,
	RadioIcon,
	RefreshCwIcon,
	SendIcon,
	ShieldCheckIcon,
	SparklesIcon,
	StickyNoteIcon,
	UnplugIcon,
	UsersIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Logo } from "@/components/logo";
import { Pulse } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { sortBoardTasks } from "../../src/boards.ts";
import {
	actorColorFor,
	type CanvasSessionState,
	type CanvasUpdateEvent,
	type SharedDesignSnapshot,
	type SurfaceCursor,
} from "../../src/canvas.ts";
import {
	shareRoleCanInteract,
	type ShareRole,
	type ShareTarget,
} from "../../src/live-links.ts";
import { formatArtifactBytes, safeArtifactPreviewKind } from "./ArtifactsView.tsx";
import { api, type BoardArtifactRef, type BoardItem, type RemoteShareSummary } from "./api.ts";
import { BoardProgressBar, BoardTab, TaskProgress, taskLine } from "./Board.tsx";
import {
	bridge,
	type GuestShareBoardReadResult,
	type GuestShareState,
} from "./bridge.ts";
import {
	CanvasSurface,
	type CanvasTransport,
	createWebGuestCanvasTransport,
	SharedDesignView,
} from "./Canvas.tsx";
import { GuestConversation } from "./GuestConversation.tsx";
import { store, type Tab, useModel } from "./model.ts";
import { errText, plural } from "./text.ts";
import { applyLook } from "./theme.ts";

function surfaceIcon(kind: ShareTarget["kind"]) {
	if (kind === "canvas") return SparklesIcon;
	if (kind === "design") return LayersIcon;
	return ClipboardListIcon;
}

function roleBadgeLabel(target: ShareTarget, role: ShareRole): string {
	if (target.kind === "board") return role === "collaborator" ? "Collaborator" : "View only";
	if (target.kind === "design") return shareRoleCanInteract(role) ? "Review & pins" : "View only";
	return shareRoleCanInteract(role) ? "Interactive" : "View only";
}

function surfaceTitle(
	target: ShareTarget,
	fallbackTitle: string,
	canvasState?: CanvasSessionState,
	designSnapshot?: SharedDesignSnapshot | null,
	boardName?: string,
): string {
	if (target.kind === "canvas") {
		const item = canvasState?.items.find((i) => i.id === target.canvasId) ?? canvasState?.items[0];
		return item?.title || fallbackTitle || target.canvasId;
	}
	if (target.kind === "design") {
		return designSnapshot?.name || fallbackTitle || target.workspace;
	}
	return boardName || target.board || fallbackTitle || "Shared board";
}

/** Inline editable display name chip for guest surfaces. */
function GuestNameChip({
	name,
	onSave,
}: {
	name: string;
	onSave: (next: string) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(name);

	const commit = () => {
		const clean = draft.trim();
		setEditing(false);
		if (clean && clean !== name) onSave(clean);
		else setDraft(name);
	};

	if (editing) {
		return (
			<div className="flex items-center gap-1">
				<Input
					autoFocus
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={commit}
					onKeyDown={(e) => {
						if (e.key === "Enter") commit();
						if (e.key === "Escape") {
							setDraft(name);
							setEditing(false);
						}
					}}
					aria-label="Your display name"
					className="h-6 w-28 px-2 text-xs"
				/>
			</div>
		);
	}

	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="xs"
						className="h-6 max-w-32 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
						onClick={() => {
							setDraft(name);
							setEditing(true);
						}}
					/>
				}
			>
				<span className="truncate">{name}</span>
				<PencilIcon className="size-2.5 shrink-0 opacity-60" />
			</TooltipTrigger>
			<TooltipContent>Change your display name</TooltipContent>
		</HoverTooltip>
	);
}

/** Slim top bar for standalone shared surfaces (zero chat/room clutter). */
function GuestSurfaceBar({
	showLogo,
	target,
	title,
	hostName,
	role,
	online,
	revoked,
	cursors,
	myActorId,
	guestName,
	onChangeGuestName,
	pinMode,
	onTogglePinMode,
	fullscreen,
	onToggleFullscreen,
	onTakeOverBoard,
	takingOverBoard,
	onLeave,
}: {
	showLogo: boolean;
	target: ShareTarget;
	title: string;
	hostName: string;
	role: ShareRole;
	online: boolean;
	revoked?: boolean;
	cursors: SurfaceCursor[];
	myActorId: string;
	guestName: string;
	onChangeGuestName: (next: string) => void;
	pinMode?: boolean;
	onTogglePinMode?: () => void;
	fullscreen?: boolean;
	onToggleFullscreen?: () => void;
	onTakeOverBoard?: () => void;
	takingOverBoard?: boolean;
	onLeave?: () => void;
}) {
	const Icon = surfaceIcon(target.kind);
	const others = useMemo(
		() => cursors.filter((c) => c.actorId !== myActorId && c.visible !== false),
		[cursors, myActorId],
	);
	const canInteract = shareRoleCanInteract(role) && !revoked;

	return (
		<header
			data-slot="guest-surface-bar"
			className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3 text-sm"
		>
			{showLogo ? <Logo className="size-4.5 shrink-0" /> : null}
			<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<div className="flex min-w-0 items-center gap-1.5">
				<span className="truncate text-xs font-semibold text-foreground" title={title}>
					{title}
				</span>
				{hostName ? (
					<span className="hidden truncate text-xs text-muted-foreground sm:inline">
						· {hostName}
					</span>
				) : null}
			</div>

			<Badge variant="secondary" className="hidden h-5 shrink-0 gap-1 px-1.5 text-[10px] sm:inline-flex">
				{target.kind === "canvas" && canInteract ? (
					<HandIcon className="size-2.5" />
				) : target.kind === "design" && canInteract ? (
					<MessageSquarePlusIcon className="size-2.5" />
				) : target.kind === "board" && role === "collaborator" ? (
					<ClipboardListIcon className="size-2.5" />
				) : (
					<EyeIcon className="size-2.5" />
				)}
				{roleBadgeLabel(target, role)}
			</Badge>

			<span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" title="End-to-end encrypted P2P">
				<span
					className={cn(
						"size-1.5 rounded-full",
						revoked ? "bg-destructive" : online ? "bg-add" : "bg-muted-foreground/45",
					)}
					aria-hidden="true"
				/>
				<span className="hidden md:inline">
					{revoked ? "Revoked" : online ? "Live P2P" : "Offline"}
				</span>
			</span>

			<span className="min-w-0 flex-1" />

			{others.length > 0 ? (
				<div className="hidden items-center gap-1 pr-1 sm:flex" title={others.map((v) => v.name).join(", ")}>
					<UsersIcon className="size-3.5 text-muted-foreground" />
					<div className="flex -space-x-1">
						{others.slice(0, 4).map((v) => (
							<span
								key={v.actorId}
								className="inline-flex size-5 items-center justify-center rounded-full text-[10px] font-semibold text-white ring-1 ring-background"
								style={{ backgroundColor: v.color }}
								title={v.name}
							>
								{v.name.slice(0, 1).toUpperCase()}
							</span>
						))}
					</div>
				</div>
			) : null}

			{target.kind === "design" && canInteract && onTogglePinMode ? (
				<Button
					size="xs"
					variant={pinMode ? "default" : "secondary"}
					aria-pressed={pinMode}
					data-action="guest-drop-pin"
					onClick={onTogglePinMode}
				>
					<MessageSquarePlusIcon data-icon="inline-start" />
					{pinMode ? "Cancel pin" : "Drop pin"}
				</Button>
			) : null}

			{target.kind === "board" && onTakeOverBoard ? (
				<Button
					size="xs"
					variant="secondary"
					disabled={takingOverBoard}
					onClick={onTakeOverBoard}
				>
					<GitForkIcon data-icon="inline-start" />
					<span className="hidden sm:inline">{takingOverBoard ? "Taking over…" : "Take over as host"}</span>
				</Button>
			) : null}

			<GuestNameChip name={guestName} onSave={onChangeGuestName} />

			{onToggleFullscreen ? (
				<HoverTooltip>
					<TooltipTrigger
						render={
							<Button
								variant="ghost"
								size="icon-xs"
								onClick={onToggleFullscreen}
								aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
							/>
						}
					>
						{fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
					</TooltipTrigger>
					<TooltipContent>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</TooltipContent>
				</HoverTooltip>
			) : null}

			{onLeave ? (
				<Button
					variant="ghost"
					size="xs"
					className="text-muted-foreground hover:text-destructive"
					onClick={onLeave}
				>
					<LogOutIcon data-icon="inline-start" />
					<span className="hidden sm:inline">Leave</span>
				</Button>
			) : null}
		</header>
	);
}

/** On-demand WebRTC artifact preview & download for web-browser Board guests. */
function WebBoardArtifactRow({ artifact }: { artifact: BoardArtifactRef }) {
	const [loading, setLoading] = useState(false);
	const [blobUrl, setBlobUrl] = useState<string | null>(null);
	const [mediaType, setMediaType] = useState<string>(artifact.mediaType);
	const [error, setError] = useState<string | null>(null);
	const urlRef = useRef<string | null>(null);

	useEffect(() => {
		return () => {
			if (urlRef.current) URL.revokeObjectURL(urlRef.current);
		};
	}, []);

	const previewKind = safeArtifactPreviewKind(mediaType);

	const loadBlob = async (): Promise<{ url: string; name: string; mediaType: string } | null> => {
		if (!bridge.guestShareBoardArtifact) {
			setError("File transfer unavailable.");
			return null;
		}
		if (urlRef.current) return { url: urlRef.current, name: artifact.name, mediaType };
		setLoading(true);
		setError(null);
		try {
			const res = await bridge.guestShareBoardArtifact(artifact.id);
			const mime = res.mediaType || artifact.mediaType || "application/octet-stream";
			const blob = new Blob([res.bytes], { type: mime });
			const url = URL.createObjectURL(blob);
			urlRef.current = url;
			setMediaType(mime);
			setBlobUrl(url);
			return { url, name: res.name || artifact.name, mediaType: mime };
		} catch (e) {
			setError(errText(e));
			return null;
		} finally {
			setLoading(false);
		}
	};

	const download = async () => {
		if (!bridge.guestShareBoardArtifact) {
			setError("File transfer unavailable.");
			return;
		}
		setLoading(true);
		setError(null);
		try {
			await bridge.guestShareBoardArtifact(artifact.id, true);
		} catch (e) {
			setError(errText(e));
		} finally {
			setLoading(false);
		}
	};

	const KindIcon =
		previewKind === "image"
			? ImageIcon
			: previewKind === "video"
				? FilmIcon
				: previewKind === "audio"
					? MusicIcon
					: FileIcon;

	return (
		<div className="flex flex-col gap-1.5 rounded-md border border-line-soft bg-muted/25 p-2 text-xs">
			<div className="flex items-center gap-2">
				<KindIcon className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate font-medium text-foreground" title={artifact.name}>
					{artifact.name}
				</span>
				<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
					{formatArtifactBytes(artifact.bytes)}
				</span>
				{previewKind && !blobUrl && !artifact.expired ? (
					<Button size="xs" variant="secondary" disabled={loading} onClick={() => void loadBlob()}>
						{loading ? <Spinner className="size-3" /> : "Preview"}
					</Button>
				) : null}
				{!artifact.expired ? (
					<Button size="icon-xs" variant="ghost" aria-label={`Download ${artifact.name}`} disabled={loading} onClick={() => void download()}>
						{loading ? <Spinner className="size-3" /> : <DownloadIcon />}
					</Button>
				) : (
					<Badge variant="outline" className="text-[10px]">Missing</Badge>
				)}
			</div>
			{error ? <span className="text-[11px] text-destructive">{error}</span> : null}
			{blobUrl && previewKind === "image" ? (
				<img src={blobUrl} alt={artifact.name} className="max-h-64 max-w-full rounded object-contain" />
			) : blobUrl && previewKind === "video" ? (
				<video src={blobUrl} controls playsInline className="max-h-72 max-w-full rounded bg-black" />
			) : blobUrl && previewKind === "audio" ? (
				<audio src={blobUrl} controls className="w-full" />
			) : null}
		</div>
	);
}

function GuestTaskIcon({ state, waits }: { state: BoardItem["state"]; waits: number[] }) {
	if (state === "taken") return <Pulse label="In progress" className="bg-primary" />;
	if (state === "done") return <CircleCheckIcon className="text-primary" />;
	if (state === "failed") return <CircleXIcon className="text-destructive" />;
	if (state === "blocked") return <CircleHelpIcon className="text-warn" />;
	return waits.length ? <HourglassIcon className="text-faint" /> : <CircleIcon className="text-faint" />;
}

/** Standalone Board viewer/collaborator for Web browser guests (uses bridge.guestShareBoard* RPCs). */
function WebGuestBoardView({
	target,
	role,
	online,
	boardTick,
	onBoardTitle,
}: {
	target: Extract<ShareTarget, { kind: "board" }>;
	role: ShareRole;
	online: boolean;
	boardTick: number;
	onBoardTitle?: (name: string) => void;
}) {
	const [data, setData] = useState<GuestShareBoardReadResult | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [newTask, setNewTask] = useState("");
	const [answers, setAnswers] = useState<Record<number, string>>({});
	const [busy, setBusy] = useState(false);

	const canCollaborate = role === "collaborator" && online;

	const reload = useCallback(async () => {
		if (!bridge.guestShareBoardRead) return;
		try {
			const res = await bridge.guestShareBoardRead({
				board: target.board,
				scope: target.scope,
			});
			setData(res);
			if (res.boardName) onBoardTitle?.(res.boardName);
			setError(null);
		} catch (e) {
			setError(errText(e));
		} finally {
			setLoading(false);
		}
	}, [target.board, target.scope, onBoardTitle]);

	useEffect(() => {
		void reload();
	}, [reload, boardTick, online]);

	const { tasks, notes } = useMemo(() => {
		const raw = Array.isArray(data?.items) ? data.items : [];
		const doneIds = new Set(raw.filter((i) => i.kind === "task" && i.state === "done").map((i) => i.id));
		const mapped: BoardItem[] = raw.map((it) => {
			const after = Array.isArray(it.after) ? it.after : [];
			const state = (it.state ?? "") as BoardItem["state"];
			return {
				id: it.id,
				kind: it.kind,
				text: it.text,
				...(it.data ? { data: it.data } : {}),
				state,
				by: it.by ?? "host",
				...(it.holder ? { holder: it.holder } : {}),
				...(it.run !== undefined ? { run: it.run } : {}),
				sub: false,
				...(it.result !== undefined ? { result: it.result } : {}),
				...(it.progress ? { progress: { ...it.progress, updatedAt: it.progress.updatedAt ?? it.updated ?? it.updatedAt ?? 0 } } : {}),
				...(it.artifacts?.length ? { artifacts: it.artifacts } : {}),
				after,
				waits: state === "open" ? after.filter((d) => !doneIds.has(d)) : [],
				...(it.about !== undefined ? { about: it.about } : {}),
				outside: Boolean(it.tainted || it.trust === "untrusted"),
				created: it.created ?? it.at ?? 0,
				updated: it.updated ?? it.updatedAt ?? it.at ?? 0,
			};
		});
		return {
			tasks: sortBoardTasks(mapped.filter((i) => i.kind === "task")),
			notes: mapped.filter((i) => i.kind === "note"),
		};
	}, [data]);

	const addTask = async () => {
		const text = newTask.trim();
		if (!text || !canCollaborate || !bridge.guestShareBoardPost || busy) return;
		setBusy(true);
		setError(null);
		try {
			await bridge.guestShareBoardPost({
				board: target.board,
				scope: target.scope,
				kind: "task",
				text,
			});
			setNewTask("");
			await reload();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const answerTask = async (id: number) => {
		const text = (answers[id] ?? "").trim();
		if (!text || !canCollaborate || !bridge.guestShareBoardAnswer || busy) return;
		setBusy(true);
		setError(null);
		try {
			await bridge.guestShareBoardAnswer(id, text);
			setAnswers((prev) => ({ ...prev, [id]: "" }));
			await reload();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	if (loading && !data) {
		return (
			<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3 p-4">
				<Skeleton className="h-6 w-48" />
				<Skeleton className="h-16 w-full rounded-lg" />
				<Skeleton className="h-16 w-full rounded-lg" />
			</div>
		);
	}

	const looseNotes = notes.filter((n) => n.about === undefined || !tasks.some((t) => t.id === n.about));

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
			<div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 border-b border-line-soft px-4 py-2.5">
				<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
					<span className="truncate">
						{tasks.length ? plural(tasks.length, "task") : "No tasks"}
						{notes.length ? ` · ${plural(notes.length, "note")}` : ""}
					</span>
					<Button variant="ghost" size="icon-xs" aria-label="Refresh board" onClick={() => void reload()}>
						<RefreshCwIcon />
					</Button>
				</div>
				<BoardProgressBar tasks={tasks} />
			</div>

			{error ? (
				<div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2 border-b bg-destructive/10 px-4 py-1.5 text-xs text-destructive">
					<span className="truncate">{error}</span>
					<Button variant="ghost" size="xs" onClick={() => setError(null)}>
						Dismiss
					</Button>
				</div>
			) : null}

			<ScrollArea className="flex min-h-0 flex-1 flex-col">
				<ScrollContent className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4 wrap-anywhere">
					{tasks.length ? (
						<ItemGroup data-slot="guest-board-tasks" className="gap-2.5">
							{tasks.map((t) => {
								const about = notes.filter((n) => n.about === t.id);
								return (
									<Item key={t.id} size="sm" data-task={t.id} data-state={t.state} className="flex-nowrap items-start rounded-lg border border-line-soft bg-card/50 p-3">
										<ItemMedia variant="icon" className="mt-0.5 size-4">
											<GuestTaskIcon state={t.state} waits={t.waits} />
										</ItemMedia>
										<ItemContent className="min-w-0 flex-1 gap-1.5">
											<ItemTitle className="line-clamp-none select-text whitespace-pre-wrap text-sm">
												<span className="text-muted-foreground">#{t.id}</span> {t.text}
											</ItemTitle>
											<ItemDescription className="line-clamp-none text-xs">
												{taskLine(t)}
												{about.length ? ` · ${plural(about.length, "note")}` : null}
												{t.artifacts?.length ? ` · ${plural(t.artifacts.length, "file")}` : null}
											</ItemDescription>
											{t.progress ? <TaskProgress progress={t.progress} /> : null}
											{t.outside ? <Badge variant="secondary" className="w-fit text-[10px]">from outside content</Badge> : null}
											{t.result ? (
												<p className="select-text whitespace-pre-wrap text-xs text-muted-foreground">{t.result}</p>
											) : null}
											{t.artifacts?.length ? (
												<div className="flex flex-col gap-1.5 pt-1">
													{t.artifacts.map((a) => (
														<WebBoardArtifactRow key={a.id} artifact={a} />
													))}
												</div>
											) : null}
											{about.length ? (
												<div className="mt-1 flex flex-col gap-1.5 border-l-2 border-line-soft pl-2.5">
													{about.map((n) => (
														<div key={n.id} className="flex flex-col gap-1 text-xs">
															<span className="text-[11px] text-muted-foreground">
																#{n.id} · {n.by}
															</span>
															<p className="select-text whitespace-pre-wrap text-foreground">{n.text}</p>
															{n.artifacts?.map((a) => (
																<WebBoardArtifactRow key={a.id} artifact={a} />
															))}
														</div>
													))}
												</div>
											) : null}
											{t.state === "blocked" && canCollaborate ? (
												<InputGroup className="mt-1">
													<InputGroupInput
														aria-label={`Answer task ${t.id}`}
														placeholder="Your answer…"
														value={answers[t.id] ?? ""}
														onChange={(e) => setAnswers((prev) => ({ ...prev, [t.id]: e.target.value }))}
														onKeyDown={(e) => {
															if (e.key === "Enter" && !e.nativeEvent.isComposing) void answerTask(t.id);
														}}
													/>
													<InputGroupAddon align="inline-end">
														<InputGroupButton
															size="icon-xs"
															aria-label="Send answer"
															disabled={busy || !(answers[t.id] ?? "").trim()}
															onClick={() => void answerTask(t.id)}
														>
															<SendIcon />
														</InputGroupButton>
													</InputGroupAddon>
												</InputGroup>
											) : null}
										</ItemContent>
									</Item>
								);
							})}
						</ItemGroup>
					) : null}

					{looseNotes.length ? (
						<div className="flex flex-col gap-2 pt-2">
							<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
								<StickyNoteIcon className="size-3.5" />
								{plural(looseNotes.length, "note")}
							</span>
							{looseNotes.map((n) => (
								<div key={n.id} className="flex flex-col gap-1.5 rounded-lg border border-line-soft bg-muted/20 p-3 text-xs">
									<span className="text-[11px] text-muted-foreground">
										#{n.id} · {n.by}
									</span>
									<p className="select-text whitespace-pre-wrap text-foreground">{n.text}</p>
									{n.artifacts?.map((a) => (
										<WebBoardArtifactRow key={a.id} artifact={a} />
									))}
								</div>
							))}
						</div>
					) : null}

					{!tasks.length && !looseNotes.length ? (
						<Empty className="py-12">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<ClipboardListIcon />
								</EmptyMedia>
								<EmptyTitle>Nothing on this board yet</EmptyTitle>
								<EmptyDescription>
									{canCollaborate ? "Add the first task below." : "Tasks and progress will appear here live."}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : null}
				</ScrollContent>
			</ScrollArea>

			{canCollaborate ? (
				<div className="shrink-0 border-t border-line-soft bg-background px-4 py-2.5">
					<div className="mx-auto max-w-3xl">
						<InputGroup>
							<InputGroupInput
								aria-label="Add a task"
								placeholder="Add a task to this board…"
								value={newTask}
								onChange={(e) => setNewTask(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.nativeEvent.isComposing) void addTask();
								}}
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Add task"
									disabled={busy || !newTask.trim()}
									onClick={() => void addTask()}
								>
									<PlusIcon />
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
					</div>
				</div>
			) : null}
		</div>
	);
}

/** Web browser standalone surface guest view. */
function WebGuestSurfaceView({ initial }: { initial: GuestShareState }) {
	const [state, setState] = useState<GuestShareState>(initial);
	const [canvasState, setCanvasState] = useState<CanvasSessionState | undefined>(() =>
		"snapshot" in initial ? initial.snapshot?.canvas : undefined,
	);
	const [canvasEvent, setCanvasEvent] = useState<{ seq: number; event: CanvasUpdateEvent } | undefined>(undefined);
	const [designSnapshot, setDesignSnapshot] = useState<SharedDesignSnapshot | null | undefined>(undefined);
	const [boardTick, setBoardTick] = useState(0);
	const [boardTitle, setBoardTitle] = useState<string | undefined>(undefined);
	const [cursors, setCursors] = useState<SurfaceCursor[]>(() =>
		"snapshot" in initial && initial.snapshot?.cursors ? initial.snapshot.cursors : [],
	);
	const [pinMode, setPinMode] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const [guestName, setGuestName] = useState<string>(() =>
		bridge.initialState?.prefs.storage?.["pine.guestName"]?.trim() || "Guest",
	);
	const canvasSeqRef = useRef(0);
	const guestNameRef = useRef(guestName);
	guestNameRef.current = guestName;

	useEffect(() => {
		applyLook(bridge.initialState?.prefs.look);
		const off = bridge.onGuestShare?.((update) => {
			if (update.kind === "state") {
				setState(update.state);
				if ("snapshot" in update.state && update.state.snapshot) {
					if (update.state.snapshot.canvas) setCanvasState(update.state.snapshot.canvas);
					if (update.state.snapshot.cursors) setCursors(update.state.snapshot.cursors);
				}
				return;
			}
			if (update.kind === "meta") {
				setState((prev) => {
					if (!("snapshot" in prev) || !prev.snapshot) return prev;
					return {
						...prev,
						snapshot: {
							...prev.snapshot,
							...(update.title !== undefined ? { title: update.title } : {}),
							...(update.role !== undefined ? { role: update.role } : {}),
							...(update.boards !== undefined ? { boards: update.boards ?? undefined } : {}),
						},
					};
				});
				return;
			}
			if (update.kind === "canvas") {
				const ev = update.canvas;
				setCanvasEvent({ seq: ++canvasSeqRef.current, event: ev });
				if ((ev.kind === "list" || ev.kind === "delete") && ev.state) setCanvasState(ev.state);
				else if (ev.kind === "doc" && ev.sessionState) setCanvasState(ev.sessionState);
				return;
			}
			if (update.kind === "design") {
				setDesignSnapshot(update.snapshot);
				return;
			}
			if (update.kind === "board") {
				setBoardTick((n) => n + 1);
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
				}
			}
		});
		return () => off?.();
	}, []);

	const updateGuestName = useCallback((next: string) => {
		const clean = next.trim().slice(0, 64);
		if (!clean) return;
		setGuestName(clean);
		guestNameRef.current = clean;
		const nextStorage = { ...(bridge.initialState?.prefs.storage ?? {}), "pine.guestName": clean };
		void bridge.prefs({ storage: nextStorage }).catch(() => {});
	}, []);

	const snapshot = "snapshot" in state ? state.snapshot : undefined;
	const target = snapshot?.target;
	const role: ShareRole = snapshot?.role ?? "viewer";

	const canvasTransport = useMemo(
		() =>
			snapshot && target?.kind === "canvas"
				? createWebGuestCanvasTransport({
						shareId: snapshot.shareId,
						role,
						guestName,
					})
				: null,
		[snapshot?.shareId, role, target?.kind, guestName],
	);

	const fetchDesign = useCallback(
		() => bridge.guestShareDesignGet?.() ?? Promise.resolve({ snapshot: null, cursors: [] }),
		[],
	);
	const sendDesignCursor = useCallback(
		(payload: { targetId: string; x?: number; y?: number; visible?: boolean }) => {
			bridge.guestShareCursor?.({ surface: "design", ...payload, name: guestNameRef.current });
		},
		[],
	);
	const addDesignPin = useCallback(
		async (payload: { file: string; x: number; y: number; note: string }) => {
			if (!bridge.guestShareDesignPin) throw new Error("Pinning unavailable.");
			await bridge.guestShareDesignPin({ ...payload, name: guestNameRef.current });
		},
		[],
	);

	if (state.status === "revoked" || state.status === "invalid") {
		return (
			<div className="flex h-dvh flex-col items-center justify-center bg-background p-6">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<Link2OffIcon />
						</EmptyMedia>
						<EmptyTitle>{state.status === "revoked" ? "Access revoked" : "Invalid share link"}</EmptyTitle>
						<EmptyDescription>{state.message || "This shared link is no longer active."}</EmptyDescription>
					</EmptyHeader>
				</Empty>
			</div>
		);
	}

	if (!snapshot || !target) {
		return (
			<div className="flex h-dvh flex-col items-center justify-center bg-background p-6">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<Spinner />
						</EmptyMedia>
						<EmptyTitle>Connecting…</EmptyTitle>
						<EmptyDescription>Opening end-to-end encrypted P2P session…</EmptyDescription>
					</EmptyHeader>
				</Empty>
			</div>
		);
	}

	const online = state.status === "live";
	const myActorId = `guest:${snapshot.shareId}`;
	const title = surfaceTitle(target, snapshot.title, canvasState, designSnapshot, boardTitle);

	return (
		<div
			data-slot="guest-surface-view"
			data-surface-kind={target.kind}
			className={cn("flex h-dvh w-screen flex-col overflow-hidden bg-background text-foreground", fullscreen && "fixed inset-0 z-50")}
		>
			<GuestSurfaceBar
				showLogo
				target={target}
				title={title}
				hostName={snapshot.hostName}
				role={role}
				online={online}
				cursors={cursors}
				myActorId={myActorId}
				guestName={guestName}
				onChangeGuestName={updateGuestName}
				pinMode={target.kind === "design" ? pinMode : undefined}
				onTogglePinMode={target.kind === "design" ? () => setPinMode((v) => !v) : undefined}
				fullscreen={target.kind !== "board" ? fullscreen : undefined}
				onToggleFullscreen={target.kind !== "board" ? () => setFullscreen((v) => !v) : undefined}
			/>

			{!online ? (
				<div className="flex shrink-0 items-center gap-2 border-b border-line-soft bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
					<UnplugIcon className="size-3.5 shrink-0" />
					<span>Host is currently offline. Waiting to reconnect…</span>
				</div>
			) : null}

			<main className="flex min-h-0 flex-1 flex-col overflow-hidden">
				{target.kind === "canvas" && canvasTransport ? (
					<CanvasSurface
						transport={canvasTransport}
						externalState={canvasState}
						externalDocEvent={canvasEvent}
						externalCursors={cursors}
						hideHeader
					/>
				) : target.kind === "design" ? (
					<SharedDesignView
						fetchDesign={fetchDesign}
						sendCursor={sendDesignCursor}
						externalSnapshot={designSnapshot}
						cursors={cursors}
						myActorId={myActorId}
						canPin={shareRoleCanInteract(snapshot.role) && online}
						onAddPin={shareRoleCanInteract(snapshot.role) ? addDesignPin : undefined}
						hideHeader
						allowFrameSwitch
						pinMode={pinMode}
						onPinModeChange={setPinMode}
					/>
				) : target.kind === "board" ? (
					<WebGuestBoardView
						target={target}
						role={role}
						online={online}
						boardTick={boardTick}
						onBoardTitle={setBoardTitle}
					/>
				) : null}
			</main>
		</div>
	);
}

/** Pine Desktop standalone surface live-share tab (`tab.kind === "live-share"` with `share.target`). */
function DesktopGuestSurfaceView({
	tab,
	share,
}: {
	tab: Tab;
	share: RemoteShareSummary;
}) {
	const s = useModel(store);
	useModel(tab);
	const shareId = share.id;
	const snapshot = s.liveShareSnapshots.get(shareId) ?? share.snapshot;
	const target = share.target ?? snapshot?.target;
	const role = snapshot?.role ?? share.role;
	const online = share.online && !share.revoked;
	const hostName = snapshot?.hostName || share.hostName;
	const guestName = s.guestDisplayName || "Guest";
	const roomKey = `live:${shareId}`;
	const cursors = s.roomCursorsOf(roomKey);
	const docEvent = s.canvasEventOf(roomKey);
	const designSnapshot = s.liveShareDesignOf(shareId);
	const myActorId = `guest:${snapshot?.shareId ?? shareId}`;

	const [pinMode, setPinMode] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const [confirmLeave, setConfirmLeave] = useState(false);
	const [takingOver, setTakingOver] = useState(false);

	const canvasTransport = useMemo<CanvasTransport | null>(() => {
		if (!target || target.kind !== "canvas") return null;
		const canInteract = shareRoleCanInteract(role) && !share.revoked;
		const actorId = `guest:${snapshot?.shareId ?? shareId}`;
		return {
			mode: "live-share",
			readOnly: !canInteract,
			me: {
				id: actorId,
				name: guestName,
				color: actorColorFor(actorId),
				kind: "guest",
				role: canInteract ? "interact" : "viewer",
			},
			list: () => api.remoteShareCanvasList(shareId),
			getDoc: (id) => api.remoteShareCanvasDoc(shareId, id),
			getAsset: (id, file) => api.remoteShareCanvasAsset(shareId, id, file),
			patchState: canInteract ? (id, ops) => api.remoteShareCanvasPatch(shareId, id, ops) : undefined,
			reportErrors: canInteract ? (id, version, errors) => void api.remoteShareCanvasErrors(shareId, id, version, errors).catch(() => {}) : undefined,
			sendCursor: (payload) => void api.remoteShareCursor(shareId, { surface: "canvas", ...payload }).catch(() => {}),
		};
	}, [target?.kind, role, share.revoked, snapshot?.shareId, shareId, guestName]);

	const fetchDesign = useCallback(() => api.remoteShareDesign(shareId), [shareId]);
	const sendDesignCursor = useCallback(
		(payload: { targetId: string; x?: number; y?: number; visible?: boolean }) => {
			void api.remoteShareCursor(shareId, { surface: "design", ...payload }).catch(() => {});
		},
		[shareId],
	);
	const addDesignPin = useCallback(
		async (payload: { file: string; x: number; y: number; note: string }) => {
			await api.remoteShareDesignPin(shareId, payload);
		},
		[shareId],
	);

	if (!target) return null;

	const title = surfaceTitle(
		target,
		snapshot?.title || share.title,
		snapshot?.canvas,
		designSnapshot,
		target.kind === "board" ? target.board : undefined,
	);

	const takeOver = async () => {
		if (target.kind !== "board" || takingOver) return;
		setTakingOver(true);
		try {
			await store.takeOverRemoteBoard(shareId, {
				board: target.board,
				scope: target.scope,
			});
		} finally {
			setTakingOver(false);
		}
	};

	return (
		<div
			data-slot="guest-surface-view"
			data-surface-kind={target.kind}
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground",
				fullscreen && "fixed inset-0 z-50",
			)}
		>
			<GuestSurfaceBar
				showLogo={false}
				target={target}
				title={title}
				hostName={hostName}
				role={role}
				online={online}
				revoked={share.revoked}
				cursors={cursors}
				myActorId={myActorId}
				guestName={guestName}
				onChangeGuestName={(name) => void store.setGuestDisplayName(name)}
				pinMode={target.kind === "design" ? pinMode : undefined}
				onTogglePinMode={target.kind === "design" ? () => setPinMode((v) => !v) : undefined}
				fullscreen={target.kind !== "board" ? fullscreen : undefined}
				onToggleFullscreen={target.kind !== "board" ? () => setFullscreen((v) => !v) : undefined}
				onTakeOverBoard={target.kind === "board" && !share.revoked ? () => void takeOver() : undefined}
				takingOverBoard={takingOver}
				onLeave={() => (share.revoked ? void store.leaveLiveShare(share.id) : setConfirmLeave(true))}
			/>

			{share.revoked ? (
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
					<span className="inline-flex items-center gap-1.5">
						<Link2OffIcon className="size-3.5 shrink-0" />
						Access to this shared surface was revoked by {hostName}.
					</span>
					<Button size="xs" variant="ghost" onClick={() => void store.leaveLiveShare(share.id)}>
						Remove
					</Button>
				</div>
			) : !online ? (
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
					<span className="inline-flex items-center gap-1.5">
						<UnplugIcon className="size-3.5 shrink-0" />
						Host is offline.
					</span>
					<Button size="xs" variant="ghost" onClick={() => void store.refreshShares()}>
						<RefreshCwIcon data-icon="inline-start" />
						Reconnect
					</Button>
				</div>
			) : null}

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
				{target.kind === "canvas" && canvasTransport ? (
					<CanvasSurface
						transport={canvasTransport}
						externalState={snapshot?.canvas}
						externalDocEvent={docEvent}
						externalCursors={cursors}
						hideHeader
					/>
				) : target.kind === "design" ? (
					<SharedDesignView
						fetchDesign={fetchDesign}
						sendCursor={sendDesignCursor}
						externalSnapshot={designSnapshot}
						cursors={cursors}
						myActorId={myActorId}
						canPin={shareRoleCanInteract(role) && online}
						onAddPin={shareRoleCanInteract(role) && !share.revoked ? addDesignPin : undefined}
						hideHeader
						allowFrameSwitch
						pinMode={pinMode}
						onPinModeChange={setPinMode}
					/>
				) : target.kind === "board" ? (
					<BoardTab tab={tab} />
				) : null}
			</div>

			<ConfirmDialog
				open={confirmLeave}
				onOpenChange={setConfirmLeave}
				title={`Leave ${title}?`}
				description={`You'll disconnect from ${hostName}'s shared surface and remove it from your sidebar.`}
				confirmLabel="Leave"
				confirmAction="leave-live-share"
				onConfirm={() => void store.leaveLiveShare(share.id)}
			/>
		</div>
	);
}

export type GuestSurfaceViewProps =
	| { mode: "web"; initial: GuestShareState }
	| { mode: "desktop"; tab: Tab; share: RemoteShareSummary };

export function GuestSurfaceView(props: GuestSurfaceViewProps) {
	if (props.mode === "web") return <WebGuestSurfaceView initial={props.initial} />;
	return <DesktopGuestSurfaceView tab={props.tab} share={props.share} />;
}

/**
 * Web guest entry router used by `App.tsx`:
 * - While connecting (before snapshot arrives), displays a clean neutral connecting shell so
 *   standalone surface links never flash conversation chrome.
 * - Once snapshot arrives, routes standalone `snapshot.target` shares to `<GuestSurfaceView />`
 *   and full conversation shares to `<GuestConversation />`.
 */
export function GuestShareEntry({ initial }: { initial: GuestShareState }) {
	const [state, setState] = useState<GuestShareState>(initial);

	useEffect(() => {
		applyLook(bridge.initialState?.prefs.look);
		const off = bridge.onGuestShare?.((update) => {
			if (update.kind === "state") setState(update.state);
		});
		bridge.ready();
		return () => off?.();
	}, []);

	if ("snapshot" in state && state.snapshot) {
		if (state.snapshot.target) return <GuestSurfaceView mode="web" initial={state} />;
		return <GuestConversation initial={state} />;
	}
	if (state.status === "invalid" || state.status === "revoked" || state.status === "offline") {
		return <GuestConversation initial={state} />;
	}
	return (
		<div className="flex h-dvh w-screen flex-col items-center justify-center bg-background p-6 text-foreground">
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<Logo className="size-6" />
					</EmptyMedia>
					<EmptyTitle className="inline-flex items-center gap-2">
						<Spinner className="size-4" />
						Connecting to Pine…
					</EmptyTitle>
					<EmptyDescription>Establishing end-to-end encrypted P2P connection…</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
						<ShieldCheckIcon className="size-3.5" />
						Zero server access to your content
					</span>
				</EmptyContent>
			</Empty>
		</div>
	);
}
