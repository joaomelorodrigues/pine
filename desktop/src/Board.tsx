// The Board tab of the panel beside a conversation: the tasks and notes that the conversation, its
// sub-agents and the agents it hands work to share (docs/references/boards.md). The owner sees who
// has which task and what was found, adds a task, takes one back, answers one that waits for them.
// Everything is read and changed through the control API. What is on a board was written by agents
// (and can repeat outside content): it is drawn as plain text, never as markup.
import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, CircleHelpIcon, CircleIcon, CircleXIcon, ClipboardListIcon, CloudOffIcon, EllipsisIcon, GitForkIcon, HourglassIcon, PlusIcon, SendIcon, StickyNoteIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ConfirmButton } from "@/components/confirm-dialog";
import { SurfaceShareControl } from "@/components/surface-share-popover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Pulse } from "@/components/pulse";
import { Skeleton } from "@/components/ui/skeleton";
import { type BoardOverallTask, boardOverallProgress, sortBoardTasks } from "../../src/boards.ts";
import { boardMentionToken } from "../../src/board-mentions.ts";
import { api, type BoardBrief, type BoardItem, type BoardProgress, type BoardView, media } from "./api.ts";
import { BoardItemArtifacts } from "./ArtifactsView.tsx";
import { store, type Tab, useModel } from "./model.ts";
import { ago, plural } from "./text.ts";
import { useLoad } from "./use-load.ts";

const SUB = "flex min-h-9 flex-none flex-col justify-center gap-2 border-b border-line-soft px-2.5 py-1.5 text-sm text-muted-foreground";
const PROGRESS_STYLE = "**:data-[slot=progress-track]:bg-foreground/15 **:data-[slot=progress-indicator]:rounded-full";

/** A board as the owner calls it. */
export const boardLabel = (b: BoardBrief) =>
	b.scope === "global"
		? `${b.name} · all agents`
		: b.scope === "agent"
			? b.agent
				? `${b.name} · all of ${b.agent}'s conversations`
				: `${b.name} · exposed`
			: b.name || "This conversation";

/** Where a task stands, in a few words. */
export function taskLine(t: BoardItem): string {
	if (t.state === "taken") return t.sub ? `A sub-agent of ${t.holder ?? "the agent"} is working on it` : `${t.holder ?? "An agent"} is working on it`;
	if (t.state === "open") return t.waits.length ? `Waiting for ${t.waits.map((w) => `#${w}`).join(", ")}` : "Open";
	return t.state === "done" ? "Done" : t.state === "failed" ? "Failed" : "Waiting for an answer";
}

/** Determinate percentage (0–100) for a task's progress, or undefined when indeterminate. */
export function boardProgressPercent(p: Pick<BoardProgress, "current" | "total">): number | undefined {
	if (p.total === undefined || p.total <= 0) return undefined;
	return Math.max(0, Math.min(100, Math.round((p.current / p.total) * 100)));
}

/** Format an ETA in seconds concisely ("18s", "4m 12s", "1h 20m"). */
export function formatBoardEta(sec: number): string {
	const s = Math.max(0, Math.round(sec));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	const rem = s % 60;
	if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
	const h = Math.floor(m / 60);
	const mins = m % 60;
	return mins ? `${h}h ${mins}m` : `${h}h`;
}

/** Single-line progress summary (`42/100 frames · 42% · Rendering · ETA 18s`). Plain text only. */
export function formatBoardProgress(p: Pick<BoardProgress, "current" | "total" | "unit" | "label" | "etaSec">): string {
	const count = p.total !== undefined ? `${p.current}/${p.total}` : `${p.current}`;
	const amount = p.unit ? `${count} ${p.unit}` : count;
	const pct = boardProgressPercent(p);
	const parts = [amount];
	if (pct !== undefined) parts.push(`${pct}%`);
	if (p.label) parts.push(p.label);
	if (p.etaSec !== undefined) parts.push(`ETA ${formatBoardEta(p.etaSec)}`);
	return parts.join(" · ");
}

/** Slim weighted global progress bar for a board's active wave (reuses StepsCapsule's Progress grammar). */
export function BoardProgressBar({ tasks, className }: { tasks: readonly BoardOverallTask[]; className?: string }) {
	const summary = boardOverallProgress(tasks);
	if (!summary) return null;
	return (
		<Progress value={summary.pct} className={cn("w-full gap-1.5 text-foreground", PROGRESS_STYLE, className)}>
			<ProgressLabel className="text-xs">Progress</ProgressLabel>
			<ProgressValue className="text-xs">{() => `${summary.done} of ${summary.total} done`}</ProgressValue>
		</Progress>
	);
}

/** Slim live progress bar and summary for a board task. Drawn as plain text (never markup). */
export function TaskProgress({ progress, className }: { progress?: BoardProgress; className?: string }) {
	if (!progress) return null;
	const pct = boardProgressPercent(progress);
	return (
		<div data-slot="task-progress" className={cn("flex w-full flex-col gap-1 pt-0.5", className)}>
			{pct !== undefined ? <Progress value={pct} aria-label={formatBoardProgress(progress)} className="w-full" /> : null}
			<span className="truncate text-xs text-muted-foreground tabular-nums select-text" title={formatBoardProgress(progress)}>
				{formatBoardProgress(progress)}
			</span>
		</div>
	);
}

function TaskIcon({ task }: { task: BoardItem }) {
	if (task.state === "taken") return <Pulse label="In progress" className="bg-primary" />;
	if (task.state === "done") return <CircleCheckIcon className="text-primary" />;
	if (task.state === "failed") return <CircleXIcon className="text-destructive" />;
	if (task.state === "blocked") return <CircleHelpIcon className="text-warn" />;
	return task.waits.length ? <HourglassIcon className="text-faint" /> : <CircleIcon className="text-faint" />;
}

/** One line to type into, with a button: a task to add, an answer to give. */
function Entry({ entry, label, placeholder, icon: Icon, send }: { entry: "answer" | "add"; label: string; placeholder: string; icon: typeof PlusIcon; send: (text: string) => Promise<unknown> | void }) {
	const [text, setText] = useState("");
	const go = () => {
		const said = text.trim();
		if (!said) return;
		setText("");
		void send(said);
	};
	return (
		<InputGroup>
			<InputGroupInput data-entry={entry} aria-label={label} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && go()} />
			<InputGroupAddon align="inline-end">
				<InputGroupButton size="icon-xs" data-action={entry === "add" ? "new-task" : "send"} aria-label={label} disabled={!text.trim()} onClick={go}>
					<Icon />
				</InputGroupButton>
			</InputGroupAddon>
		</InputGroup>
	);
}

/** The fields of a note or a task, each as a small label: what agents compare without reading prose. */
/** Task numbers the way a person writes them: "2–7, 9". */
export function spans(ids: number[]): string {
	const sorted = [...new Set(ids)].sort((a, b) => a - b);
	const out: string[] = [];
	for (let i = 0; i < sorted.length; i++) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
		out.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
		i = j;
	}
	return out.join(", ");
}

/** A field as words: the tasks a pool's note came with are said as "for tasks 2–7", everything else as it is. */
function fieldText(k: string, v: unknown): string {
	if (k === "tasks" && Array.isArray(v) && v.every((x) => typeof x === "number")) return `for task${v.length === 1 ? "" : "s"} ${spans(v as number[])}`;
	// An answer says which question it answers.
	if (k === "question" && typeof v === "string") return `answers: ${v}`;
	return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
}

function Fields({ data }: { data?: Record<string, unknown> }) {
	const fields = Object.entries(data ?? {}).slice(0, 8);
	if (!fields.length) return null;
	return (
		<span className="flex flex-wrap gap-1">
			{fields.map(([k, v]) => (
				<Badge variant="secondary" key={k} className="max-w-full">
					<span className="truncate font-mono" title={fieldText(k, v)}>{fieldText(k, v)}</span>
				</Badge>
			))}
		</span>
	);
}

/** With no details, only a title that ran past the second line needs to unfold. */
function TaskTitle({ task, shown, details }: { task: BoardItem; shown: boolean; details: boolean }) {
	const text = useRef<HTMLSpanElement>(null);
	const [clipped, setClipped] = useState(false);
	useLayoutEffect(() => {
		const el = text.current;
		if (!el || shown || details) return;
		const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
		measure();
		const resize = new ResizeObserver(measure);
		resize.observe(el);
		return () => resize.disconnect();
	}, [shown, details, task.text, clipped]);
	const label = (
		<span ref={text} className={cn("block min-w-0 flex-1", shown ? "whitespace-pre-wrap" : "line-clamp-2")}>
			<span className="text-muted-foreground">#{task.id}</span> {task.text}
		</span>
	);
	const Chevron = shown ? ChevronDownIcon : ChevronRightIcon;
	return (
		<ItemTitle className="line-clamp-none w-full select-text">
			{task.state !== "blocked" && (details || clipped || shown) ? (
				<CollapsibleTrigger data-action-row className="flex min-h-6 w-full items-start gap-1 rounded-sm text-left select-text">
					{label}
					<Chevron className="size-4 shrink-0 text-muted-foreground" />
				</CollapsibleTrigger>
			) : label}
		</ItemTitle>
	);
}

export interface BoardActions {
	post(text: string): Promise<unknown> | void;
	act(item: number, action: "reopen" | "answer" | "done" | "remove", text?: string): Promise<unknown> | void;
	mention?: (token: string) => void;
	resolveArtifactUrl?: (artifactId: string, inline: boolean) => string;
	openArtifacts?: () => void;
}

/** What is on a board: its tasks, each with where it stands and what the owner can do with it, then the notes. */
export function BoardList({
	view,
	actions,
	readOnlyAdmin = false,
	offline = false,
}: {
	view: BoardView;
	actions: BoardActions;
	/** True for collaborator grants (cannot reopen/done/remove tasks or notes, can still mention & answer blocked tasks). */
	readOnlyAdmin?: boolean;
	/** True when displaying a cached offline snapshot (disables inline answer & mutating menu actions). */
	offline?: boolean;
}) {
	const [open, setOpen] = useState<Set<number>>(new Set());
	const toggle = (id: number) => setOpen((was) => new Set(was.has(id) ? [...was].filter((x) => x !== id) : [...was, id]));
	const tasks = sortBoardTasks(view.tasks);
	const notesOf = (task: number) => view.notes.filter((n) => n.about === task);
	const loose = view.notes.filter((n) => n.about === undefined || !view.tasks.some((t) => t.id === n.about));
	const allowAdmin = !readOnlyAdmin && !offline;
	return (
		<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent className="flex min-h-full flex-col gap-3 p-2 wrap-anywhere">
				{tasks.length ? (
					<ItemGroup data-slot="board-tasks" className="has-data-[size=sm]:gap-3">
						{tasks.map((t) => {
							const shown = open.has(t.id) || t.state === "blocked";
							const about = notesOf(t.id);
							const result = t.result ? <p className="whitespace-pre-wrap text-muted-foreground select-text">{t.result}</p> : null;
							const details = Boolean(about.length || (t.result && t.state !== "failed") || Object.keys(t.data ?? {}).length || (t.artifacts?.length ?? 0) > 2);
							const hasMenu = Boolean((actions.mention && !offline) || allowAdmin);
							return (
								<Item size="sm" key={t.id} data-task={t.id} data-state={t.state} data-by={t.by} className="flex-nowrap items-start">
									<ItemMedia variant="icon" className="size-4">
										<TaskIcon task={t} />
									</ItemMedia>
									{/* The task's text opens the rest of it, by a click or the keyboard. A task that waits for the owner stays open. */}
									<Collapsible open={shown} onOpenChange={() => t.state !== "blocked" && toggle(t.id)} render={<ItemContent className="min-w-0" />}>
										<TaskTitle task={t} shown={shown} details={details} />
										<ItemDescription className="line-clamp-none">
											{taskLine(t)}
											{t.by === "owner" ? " · yours" : null}
											{about.length ? ` · ${plural(about.length, "note")}` : null}
											{t.artifacts?.length ? ` · ${plural(t.artifacts.length, "file")}` : null}
										</ItemDescription>
										{t.progress ? <TaskProgress progress={t.progress} /> : null}
										{t.outside ? <Badge variant="secondary">from outside content</Badge> : null}
										{t.artifacts?.length ? (
											<BoardItemArtifacts
												artifacts={t.artifacts}
												resolveUrl={actions.resolveArtifactUrl}
												expanded={shown}
												onExpand={t.state !== "blocked" ? () => !shown && toggle(t.id) : undefined}
												onOpenPanel={actions.openArtifacts}
											/>
										) : null}
										<CollapsibleContent className="flex flex-col gap-1">
											<Fields data={t.data} />
											{t.state !== "failed" ? result : null}
											{about.map((n) => <Note note={n} key={n.id} resolveArtifactUrl={actions.resolveArtifactUrl} openArtifacts={actions.openArtifacts} />)}
										</CollapsibleContent>
										{t.state === "failed" ? result : null}
										{t.state === "blocked" && !offline ? <Entry entry="answer" label={`Answer task ${t.id}`} placeholder="Your answer" icon={SendIcon} send={(text) => actions.act(t.id, "answer", text)} /> : null}
									</Collapsible>
									{hasMenu ? (
										<ItemActions>
											<DropdownMenu>
												<DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" data-action="task-menu" aria-label={`Actions for task ${t.id}`} />}>
													<EllipsisIcon />
												</DropdownMenuTrigger>
												<DropdownMenuContent align="end">
													<DropdownMenuGroup>
														{actions.mention && !offline ? <DropdownMenuItem onClick={() => actions.mention!(boardMentionToken(view.board.name, t.id))}>Mention in chat</DropdownMenuItem> : null}
														{allowAdmin && t.state === "taken" ? <DropdownMenuItem onClick={() => void actions.act(t.id, "reopen")}>Take it back</DropdownMenuItem> : null}
														{allowAdmin && (t.state === "done" || t.state === "failed" || t.state === "blocked") ? <DropdownMenuItem onClick={() => void actions.act(t.id, "reopen")}>Reopen</DropdownMenuItem> : null}
														{allowAdmin && t.state !== "done" ? <DropdownMenuItem onClick={() => void actions.act(t.id, "done")}>Mark as done</DropdownMenuItem> : null}
													</DropdownMenuGroup>
													{allowAdmin ? (
														<>
															<DropdownMenuSeparator />
															<DropdownMenuGroup>
																<DropdownMenuItem variant="destructive" data-action="remove" onClick={() => void actions.act(t.id, "remove")}>
																	Remove
																</DropdownMenuItem>
															</DropdownMenuGroup>
														</>
													) : null}
												</DropdownMenuContent>
											</DropdownMenu>
										</ItemActions>
									) : null}
								</Item>
							);
						})}
					</ItemGroup>
				) : null}
				{loose.length ? (
					<div className="flex flex-col gap-2 px-2" data-slot="board-notes">
						<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<StickyNoteIcon className="size-3.5 shrink-0" />
							{plural(loose.length, "note")}
						</span>
						{loose.map((n) => (
							<Note
								note={n}
								key={n.id}
								remove={allowAdmin ? () => void actions.act(n.id, "remove") : undefined}
								resolveArtifactUrl={actions.resolveArtifactUrl}
								openArtifacts={actions.openArtifacts}
							/>
						))}
					</div>
				) : null}
				{!view.tasks.length && !loose.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><ClipboardListIcon /></EmptyMedia><EmptyTitle>Nothing on this board yet</EmptyTitle><EmptyDescription>Add a task below, or ask the agent to split a job among sub-agents.</EmptyDescription></EmptyHeader></Empty> : null}
			</ScrollContent>
		</ScrollArea>
	);
}

function Note({
	note,
	remove,
	resolveArtifactUrl,
	openArtifacts,
}: {
	note: BoardItem;
	remove?: () => void;
	resolveArtifactUrl?: (artifactId: string, inline: boolean) => string;
	openArtifacts?: () => void;
}) {
	return (
		<div className="flex flex-col gap-1 border-l-2 border-line-soft pl-2" data-note={note.id}>
			<span className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
				<span>
					#{note.id} · {note.by === "owner" ? "you" : note.by}
				</span>
				{note.outside ? <Badge variant="secondary">from outside content</Badge> : null}
				<span className="flex-1" />
				{remove ? (
					<Button variant="destructive" size="xs" onClick={remove}>
						Remove
					</Button>
				) : null}
			</span>
			<p className="whitespace-pre-wrap select-text">{note.text}</p>
			<Fields data={note.data} />
			{note.artifacts?.length ? (
				<BoardItemArtifacts
					artifacts={note.artifacts}
					resolveUrl={resolveArtifactUrl}
					expanded
					onOpenPanel={openArtifacts}
				/>
			) : null}
		</div>
	);
}

/** How a board stands, in a line. */
function countsLine(b: BoardBrief): string {
	const c = b.counts;
	const parts = [c.taken ? `${c.taken} in progress` : "", c.open ? `${c.open} open` : "", c.blocked ? `${c.blocked} waiting for an answer` : "", c.failed ? `${c.failed} failed` : "", c.done ? `${c.done} done` : ""].filter(Boolean);
	return parts.join(" · ") || (c.notes ? plural(c.notes, "note") : "empty");
}

export function BoardTab({ tab }: { tab: Tab }) {
	useModel(tab);
	useModel(store);
	const isLiveShare = tab.kind === "live-share";
	const liveShareId = isLiveShare ? (tab.liveShareId ?? tab.session) : undefined;
	const liveShare = liveShareId ? store.remoteShareOf(liveShareId) : undefined;
	const canBoard = isLiveShare ? store.canLiveShareBoard(liveShare) : true;
	const boardAccess = isLiveShare ? store.liveShareBoardAccessOf(liveShare) : "owner";
	const isViewerOnly = isLiveShare && boardAccess === "viewer";
	const isCollaboratorOnly = isLiveShare && (boardAccess === "collaborator" || boardAccess === "viewer");
	const boards = isLiveShare && liveShareId ? store.liveShareBoardsOf(liveShareId) : tab.boards;
	const boardTick = isLiveShare && liveShareId ? store.liveShareBoardTickOf(liveShareId) : tab.boardTick;
	const [picked, setPicked] = useState<number | undefined>(tab.boardPicked);
	const [takingOver, setTakingOver] = useState(false);
	useEffect(() => setPicked(tab.boardPicked), [tab.key, tab.boardPicked]);
	useEffect(() => {
		if (isLiveShare && liveShareId && canBoard && !store.hasLiveShareBoards(liveShareId)) {
			void store.refreshLiveShareBoards(liveShareId);
		}
	}, [isLiveShare, liveShareId, canBoard, liveShare?.online]);
	const board = boards.find((b) => b.id === picked) ?? boards[0];
	const view = useLoad(async (): Promise<(BoardView & { cached?: boolean; cachedAt?: number }) | undefined> => {
		if (!board) return undefined;
		if (isLiveShare && liveShareId) {
			const res = await api.remoteShareBoardRead(liveShareId, {
				board: board.name,
				...(board.scope === "agent" ? { scope: "agent" as const } : {}),
			});
			const rawItems = Array.isArray(res?.items) ? res.items : [];
			const doneIds = new Set(rawItems.filter((i) => i.kind === "task" && i.state === "done").map((i) => i.id));
			const toBoardItem = (it: (typeof rawItems)[number]): BoardItem => {
				const after = Array.isArray(it.after) ? it.after : [];
				const state = (it.state ?? "") as BoardItem["state"];
				return {
					id: it.id,
					kind: it.kind,
					text: it.text,
					...(it.data ? { data: it.data } : {}),
					state,
					by: it.by,
					...(it.holder ? { holder: it.holder } : {}),
					...(it.run !== undefined ? { run: it.run } : {}),
					sub: false,
					...(it.result !== undefined ? { result: it.result } : {}),
					...(it.progress ? { progress: it.progress } : {}),
					...(it.artifacts?.length ? { artifacts: it.artifacts } : {}),
					after,
					waits: state === "open" ? after.filter((dep) => !doneIds.has(dep)) : [],
					...(it.about !== undefined ? { about: it.about } : {}),
					outside: Boolean(it.tainted || it.trust === "untrusted"),
					created: it.created ?? 0,
					updated: it.updated ?? 0,
				};
			};
			const mapped = rawItems.map(toBoardItem);
			return {
				board: {
					id: res.boardId ?? board.id,
					scope: res.boardScope === "agent" ? "agent" : "local",
					agent: "",
					session: "",
					name: res.boardName ?? board.name,
					counts: res.counts ?? board.counts,
				},
				tasks: mapped.filter((i) => i.kind === "task"),
				notes: mapped.filter((i) => i.kind === "note"),
				...(res.cached ? { cached: true, cachedAt: res.cachedAt } : {}),
			};
		}
		return await api.board(board.id);
	}, [tab.key, isLiveShare, liveShareId, board?.id, board?.name, board?.scope, boardTick, liveShare?.online]);
	const current = view.data?.board.id === board?.id ? view.data : undefined;
	const isOfflineCached = Boolean(isLiveShare && current?.cached);
	const takeOver = async () => {
		if (!isLiveShare || !liveShareId || !board || takingOver) return;
		setTakingOver(true);
		try {
			await store.takeOverRemoteBoard(liveShareId, {
				board: board.name,
				scope: board.scope === "agent" ? "agent" : "local",
			});
		} finally {
			setTakingOver(false);
		}
	};
	const done = () => (isLiveShare && liveShareId ? store.refreshLiveShareBoards(liveShareId) : store.refreshBoards(tab));
	const actions: BoardActions = isLiveShare && liveShareId
		? {
				post: (text) =>
					store
						.attempt(() =>
							api.remoteShareBoardPost(liveShareId, {
								...(board ? { board: board.name } : {}),
								...(board?.scope === "agent" ? { scope: "agent" as const } : {}),
								kind: "task",
								text,
							}),
						)
						.then(done),
				act: (item, action, text) =>
					store.attempt(() => api.remoteShareBoardAct(liveShareId, { id: item, action, ...(text !== undefined ? { text } : {}) })).then(done),
				mention: (token) => window.dispatchEvent(new CustomEvent("pine:room-mention", { detail: { shareId: liveShareId, token } })),
				resolveArtifactUrl: (artifactId, inline) => media.remoteShareArtifact(liveShareId, artifactId, inline),
				openArtifacts: () => store.openArtifacts(),
			}
		: {
				post: (text) => store.attempt(() => api.boardPost(board ? board.id : { agent: tab.agent, session: tab.session }, text)).then(done),
				act: (item, action, text) => store.attempt(() => api.boardAct(item, action, text)).then(done),
				mention: (token) => tab.insertMention(token),
				resolveArtifactUrl: (artifactId, inline) => media.artifact(artifactId, inline),
				openArtifacts: () => store.openArtifacts(),
			};
	const add = isOfflineCached || isViewerOnly ? null : (
		<div className="flex-none border-t border-line-soft p-2">
			<Entry entry="add" label="Add a task" placeholder="Add a task for whoever takes it next" icon={PlusIcon} send={actions.post} />
		</div>
	);
	if (!board)
		return (
			<>
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<ClipboardListIcon />
						</EmptyMedia>
						<EmptyTitle>No board yet</EmptyTitle>
						<EmptyDescription>
							A board tracks a job that several agents share: the tasks, who has each one, and what they found. The agent starts a board when it splits a job among sub-agents, or you can add the first task here.
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
				{add}
			</>
		);
	const items = boards.map((b) => ({ value: String(b.id), label: boardLabel(b) }));
	return (
		<>
			<div className={SUB} data-slot="board-bar">
				<div className="flex min-w-0 items-center gap-1.5">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
						{boards.length > 1 ? (
							<Select items={items} value={String(board.id)} onValueChange={(v) => setPicked(Number(v))}>
								<SelectTrigger size="sm" aria-label="Which board" className="max-w-full min-w-0">
									<SelectValue><span className="truncate">{boardLabel(board)}</span></SelectValue>
								</SelectTrigger>
								<SelectContent alignItemWithTrigger={false} align="start" className="w-max max-w-[min(24rem,var(--available-width))]">
									<SelectGroup>
										{items.map((o) => (
											<SelectItem key={o.value} value={o.value}>
												<span className="min-w-0 wrap-anywhere whitespace-normal">{o.label}</span>
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						) : (
							<span className="wrap-anywhere text-foreground">{boardLabel(board)}</span>
						)}
						<span className="min-w-0 truncate" title={countsLine(board)}>{countsLine(board)}</span>
					</div>
					{!isLiveShare && board.scope !== "global" ? (
						<SurfaceShareControl
							agent={tab.agent}
							session={tab.session}
							target={{ kind: "board", board: board.name, scope: board.scope === "agent" ? "agent" : "local" }}
							label={boardLabel(board)}
							compact
						/>
					) : null}
					{!isCollaboratorOnly && !isOfflineCached ? (
						<ConfirmButton
							key={board.id}
							disabled={!current}
							label="Clear"
							size="xs"
							action="clear"
							title={`Remove the board “${boardLabel(board)}”?`}
							description="This also deletes the board's tasks, results and notes. A sub-agent still working on one of the tasks finishes without the board."
							confirmLabel="Remove"
							onConfirm={() =>
								store
									.attempt(() => (isLiveShare && liveShareId ? api.remoteShareBoardRemove(liveShareId, { board: board.name }) : api.boardRemove(board.id)))
									.then(done)
							}
						/>
					) : null}
					{isLiveShare && liveShareId && !isOfflineCached ? (
						<DropdownMenu>
							<DropdownMenuTrigger
								render={<Button variant="ghost" size="icon-xs" aria-label="Shared board actions" disabled={!current || takingOver} />}
							>
								<EllipsisIcon />
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuGroup>
									<DropdownMenuItem disabled={takingOver} onClick={() => void takeOver()}>
										<GitForkIcon className="size-3.5" />
										Take over as host
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					) : null}
				</div>
				{current ? <BoardProgressBar tasks={current.tasks} /> : null}
			</div>
			{isOfflineCached ? (
				<div
					data-slot="board-offline-banner"
					className="flex flex-none flex-wrap items-center gap-2 border-b border-line-soft bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground"
				>
					<CloudOffIcon className="size-3.5 shrink-0" />
					<span className="min-w-0 flex-1">
						Host offline{current?.cachedAt ? ` · cached ${ago(current.cachedAt)}` : " · cached"}
					</span>
					<Button size="xs" variant="secondary" disabled={takingOver} onClick={() => void takeOver()}>
						<GitForkIcon data-icon="inline-start" />
						{takingOver ? "Taking over…" : "Take over as host"}
					</Button>
				</div>
			) : null}
			{current ? <BoardList key={board.id} view={current} actions={actions} readOnlyAdmin={isCollaboratorOnly} offline={isOfflineCached || isViewerOnly} /> : view.error && !view.loading ? (
				<Empty><EmptyHeader><EmptyMedia variant="icon"><ClipboardListIcon /></EmptyMedia><EmptyTitle>Could not load the board</EmptyTitle><EmptyDescription>{view.error}</EmptyDescription></EmptyHeader></Empty>
			) : (
				<ItemGroup aria-busy="true" aria-label="Loading the board" className="min-h-0 flex-1 overflow-hidden p-2 has-data-[size=sm]:gap-3">
					{[1, 2, 3].map((n) => (
						<Item key={n} size="sm" className="items-start">
							<Skeleton className="size-4 rounded-full" />
							<ItemContent><Skeleton className="h-5 w-3/4" /><Skeleton className="h-4 w-1/3" /></ItemContent>
						</Item>
					))}
				</ItemGroup>
			)}
			{add}
		</>
	);
}
