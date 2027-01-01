// The panel beside a conversation: the files with an editor, what changed in the folder (git, or
// what the last message changed), the owner's terminal, the agent's browser and design canvas, the
// agent itself (AgentView.tsx), and, while there is something in them, what its commands left
// running and the board it shares with its sub-agents (Board.tsx). Everything is read through the control API; a file is written through it too, by
// the daemon, inside a sandbox that reaches only this folder.
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, Columns2Icon, DownloadIcon, ExternalLinkIcon, FileIcon, FolderIcon, GitBranchIcon, GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, LockIcon, PencilIcon, PlayIcon, RotateCwIcon, Rows2Icon, SaveIcon, SearchIcon, SquareTerminalIcon, TextSearchIcon, Undo2Icon, Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { DiffBlock } from "@/components/diff-block";
import { Printed } from "@/components/printed";
import { SideSheet } from "@/components/side-sheet";
import { agentBasePath, api, type Change, type GitBrief, type GitPrBrief, media, mediaSrcSet } from "./api.ts";
import { AgentView } from "./AgentView.tsx";
import { Pinned } from "./Pinned.tsx";
import { ArtifactsPanel, formatArtifactBytes } from "./ArtifactsView.tsx";
import { hasParticipantsForTab, participantsCountForTab, ParticipantsPanel } from "@/components/participants-panel";
import { useFileTabStrip } from "./AgentFiles.tsx";
import { Editor } from "./Editor.tsx";
import { ImageViewer } from "./ImageViewer.tsx";
import { Markdown, Video, type Where } from "./markdown.tsx";
import { isMarkdownFile, parentDirOf } from "./markdown-clean.ts";
import { BoardTab } from "./Board.tsx";
import { CanvasPanel, LiveShareDesignPanel } from "./Canvas.tsx";
import { SimulatorView } from "./Simulator.tsx";
import { bridge, type BrowserRoomAudio, type ShareAnchor } from "./bridge.ts";
import { codeTabOf, resolveCodeDock } from "./code-dock.ts";
import * as dock from "./dock.ts";
import { isCodeTab, type CodeTabName } from "../electron/window-layout.ts";
import { onMediaContextMenu } from "./media-menu.ts";
import { BROWSER_AUDIO, changeRanges, changesRange, type ChangesRange, type CodeView, DISK, mediaKind, ROOM, store, type Tab, useModel, useSignal } from "./model.ts";
import { ciDotTone, ciLabel, ciTextTone, prTone, safeGitHubPrUrl } from "./sidebar/git.tsx";
import { clock, errText, oneLine, plural, short, size, tilde } from "./text.ts";
import { ConfirmButton, ConfirmDialog } from "@/components/confirm-dialog";
import { CODE_LINES, LISTBOX, onPick, rowClass, TREE_ITEM } from "./lists.tsx";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { Tree, TreeGroup, TreeItem, TreeItemLabel } from "@ui-sdk/react/tree";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useLoad } from "./use-load.ts";
import { TerminalView } from "./Terminal.tsx";
import { BrowserView } from "./Browser.tsx";
import { DesignPanel } from "./Design.tsx";
import { Pulse } from "@/components/pulse";
import { FileIcon as FileKind } from "@/components/file-icon";
import { downloadFromView, SHOW_IN, useFileActions } from "./FileActions.tsx";
import { anchorOf, canShareFiles, shareIcon, shareWorkspacePaths } from "./share.ts";
import { Skeleton } from "@/components/ui/skeleton";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { cn } from "@/lib/utils";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";

// The panel's parts: a bar of controls with a line under it, and what scrolls below: a stock
// ScrollArea that fades where it is cut (scroll-fade sits on its viewport, the element that
// scrolls), a flex column so that its viewport shrinks to it, and a sideways bar where a diff can
// be wider than the panel. Inside, a flex column at least its height, for an Empty centred with `m-auto`.
export const SUB = "flex min-h-9 flex-none items-center gap-1.5 border-b border-line-soft px-2.5 py-1.5 text-sm text-muted-foreground";
const PICTURE = "block max-h-80 max-w-[min(100%,var(--container-md))] rounded-lg border";
const STATUS: Record<string, string> = { M: "text-warn", A: "text-add", "?": "text-add", C: "text-add", D: "text-del", U: "text-del", R: "text-info" };

/**
 * The color git gives a path of the folder, for its icon in the tree and the search: a file by its
 * own status, a folder by what is in it (new where all of it is new, changed otherwise), as an
 * editor's tree marks them. Nothing for what git does not name, or outside a repository.
 */
function gitTones(data?: { root: string; top?: string; files: Change[] }): (path: string, dir?: boolean) => string | undefined {
	if (!data?.top || !data.files.length) return () => undefined;
	// git names a path from the top of the repository, which the folder may lie below.
	const below = data.root.startsWith(`${data.top}/`) ? `${data.root.slice(data.top.length + 1)}/` : "";
	const status = new Map<string, string>();
	// Precompute every ancestor directory's aggregated tone once in O(files * depth) instead of scanning files per directory row.
	const dirTone = new Map<string, string>();
	for (const f of data.files) {
		status.set(f.path, f.status);
		const isNew = f.status === "?" || f.status === "A";
		const cleaned = f.path.endsWith("/") ? f.path.slice(0, -1) : f.path;
		for (let slash = cleaned.lastIndexOf("/"); slash > 0; slash = cleaned.lastIndexOf("/", slash - 1)) {
			const ancestor = cleaned.slice(0, slash);
			const prev = dirTone.get(ancestor);
			if (prev === STATUS.M) break;
			dirTone.set(ancestor, isNew ? STATUS.A : STATUS.M);
		}
	}
	return (p, dir) => {
		const full = below + p;
		let own = status.get(full) ?? status.get(`${full}/`);
		for (let slash = full.lastIndexOf("/"); !own && slash > 0; slash = full.lastIndexOf("/", slash - 1)) {
			own = status.get(full.slice(0, slash + 1));
		}
		if (own) return STATUS[own];
		if (!dir) return undefined;
		return dirTone.get(full);
	};
}

/** A unified diff, colored line by line (shared with markdown diffs in chat and the manual). */
export function Diff({ text }: { text: string }) {
	return <div className="p-2"><DiffBlock text={text} /></div>;
}

/** A shortened value in a panel. The full text is selectable by keyboard and touch as well. */
export function PanelValue({ value, children, className, current }: { value: string; children: React.ReactNode; className?: string; current?: boolean }) {
	return (
		<Popover>
			<PopoverTrigger data-action-row="" aria-label={value} aria-current={current ? "page" : undefined} className={cn("flex min-h-6 min-w-6 max-w-full items-center rounded-md text-left data-[popup-open]:bg-active-fill", className)}>
				{children}
			</PopoverTrigger>
			<PopoverContent align="start" className="max-h-[min(50dvh,var(--available-height))] max-w-[calc(100vw-2rem)] overflow-auto">
				<code className="wrap-anywhere select-text">{value}</code>
			</PopoverContent>
		</Popover>
	);
}

/** Keep the filename, extension and dirty mark ahead of the folder trail in a narrow split. */
export function PathCrumbs({ path, children }: { path: string; children?: React.ReactNode }) {
	const parts = path.split("/");
	const name = parts.pop()!;
	const dot = name.lastIndexOf(".");
	const suffix = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : "";
	const trail = parts.length > 3 ? [parts[0], "…", parts.at(-1)!] : parts;
	return (
		<Breadcrumb className="@container/path min-w-0 flex-1">
			<BreadcrumbList className="flex-nowrap">
				{trail.map((part, i) => {
					const last = i === trail.length - 1;
					return (
						<Fragment key={i}>
							<BreadcrumbItem className={cn("hidden min-w-0 shrink-0 @md/path:max-w-1/5 @md/path:inline-flex", last && "max-w-2/5 @3xs/path:inline-flex")}>
								<span className="truncate font-mono">{last && i > 0 ? <span className="@md/path:hidden">…/</span> : null}{part}</span>
							</BreadcrumbItem>
							<BreadcrumbSeparator className={cn("hidden shrink-0 @md/path:block", last && "@3xs/path:block")} />
						</Fragment>
					);
				})}
				<BreadcrumbItem className="min-w-0">
					<PanelValue value={path} current>
						<span data-slot="breadcrumb-page" className="flex min-w-0 font-mono text-foreground">
							<span className="truncate">{name.slice(0, name.length - suffix.length)}</span>
							{suffix ? <span className="shrink-0">{suffix}</span> : null}
						</span>
					</PanelValue>
					{children}
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	);
}

function ChangeRowSkeleton() {
	return (
		<div data-slot="change-row-skeleton" className={rowClass()} aria-hidden>
			<Skeleton className="size-4 flex-none" />
			<Skeleton className="h-4 w-24" />
			<Skeleton className="h-4 min-w-0 flex-1" />
			<Skeleton className="h-4 w-8" />
		</div>
	);
}

/** A few line bars where a diff, a file or a list is read. */
/**
 * A file that is a picture, a video or a sound, shown as what it is. `fill` gives it the room of its pane (the Files
 * tab, whose parent has a height); else it keeps the size it has in the pane beside a conversation.
 */
export function MediaFile({ kind, src, name, fill }: { kind: "image" | "video" | "audio"; src: string; name: string; fill?: boolean }) {
	const srcSet = kind === "image" ? mediaSrcSet(src) : undefined;
	return (
		<div data-slot="media-file" data-kind={kind} className={fill ? "flex min-h-0 min-w-0 flex-1 items-center justify-center p-3.5" : "p-3.5"}>
			{kind === "image" ? (
				<img
					className={fill ? "block max-h-full max-w-full rounded-lg border object-contain" : PICTURE}
					src={src}
					srcSet={srcSet}
					sizes={srcSet ? (fill ? "(max-width: 768px) 95vw, 70vw" : "(max-width: 480px) 92vw, 448px") : undefined}
					loading="lazy"
					alt={name}
					onContextMenu={onMediaContextMenu("image", src)}
				/>
			) : kind === "video" ? (
				<Video className={cn("block rounded-lg bg-black", fill ? "max-h-full max-w-full" : "max-h-90 max-w-[min(100%,var(--container-lg))]")} src={src} onContextMenu={onMediaContextMenu("video", src)} />
			) : (
				<audio className="block w-full max-w-md" src={src} controls onContextMenu={onMediaContextMenu("audio", src)} />
			)}
		</div>
	);
}

export function LinesSkeleton({ rows = 6 }: { rows?: number }) {
	return (
		<div data-slot="lines-skeleton" className="flex flex-col gap-2 p-3" aria-hidden>
			{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-4" style={{ width: `${[85, 60, 75, 40, 90, 55][i % 6]}%` }} />)}
		</div>
	);
}

/** Leave room for both icon columns, a name and a lock even in the smallest Home tree. */
export const indentOf = (depth: number) => ({ paddingLeft: `clamp(0.625rem, calc(var(--spacing) * ${2.5 + depth * 3.5}), 100% - 9rem)` });

/** One row of the file tree: a folder (open or not) or a file with its size, indented by its depth. */
export function DirRow(props: { name: string; path?: string; dir: boolean; size: number; depth: number; open?: boolean; active?: boolean; /** Cut, and waiting to be pasted: drawn faded. */ cut?: boolean; /** git's color for it (`gitTones`). */ tone?: string; /** One of the agent's own files (AGENTS.md and the others): its name drawn grey. */ own?: boolean; skeleton?: false } | { name?: undefined; dir?: undefined; size?: undefined; depth: number; open?: undefined; active?: undefined; /** While a folder is read: a row of its shape. */ skeleton: true }) {
	const indent = indentOf(props.depth);
	if (props.skeleton || props.name === undefined)
		return (
			<div data-slot="dir-row-skeleton" className={rowClass()} style={indent} aria-hidden>
				<span className="w-3.5 flex-none" />
				<Skeleton className="size-4 flex-none" />
				<Skeleton className="h-4 w-28" />
			</div>
		);
	const { name, dir, size: bytes, open, active, cut, tone, own } = props;
	return (
		<TreeItemLabel className={cn(rowClass(active), "@container", cut && "opacity-50")} style={indent} title={props.path ?? name}>
			{dir ? (open ? <ChevronDownIcon className="size-3.5 shrink-0 text-faint" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-faint" />) : <span className="w-3.5 flex-none" />}
			<FileKind name={name} dir={dir} open={open} tone={tone} />
			<span className={cn("min-w-0 flex-1 truncate", own && "text-muted-foreground")}>{name}</span>
			{!dir ? <span className="hidden shrink-0 text-muted-foreground tabular-nums @min-[12rem]:inline">{size(bytes)}</span> : null}
		</TreeItemLabel>
	);
}

// ---- its views -------------------------------------------------------------------------------------

/** One changed file in a list: its status, name, folder and lines added and removed. */
export function ChangeRow(props: { c: Change; skeleton?: false } | { c?: undefined; /** While the list loads: a row of its shape. */ skeleton: true }) {
	if (props.skeleton || !props.c) return <ChangeRowSkeleton />;
	const c = props.c;
	const at = c.path.lastIndexOf("/");
	return (
		<ListboxItem value={c.path} label={c.path.slice(at + 1)} className={rowClass()} title={c.path}>
			<span className={cn("w-4 flex-none text-center font-mono font-semibold", STATUS[c.status])}>{c.status === "?" ? "U" : c.status}</span>
			<span className="truncate">{c.path.slice(at + 1)}</span>
			<span className="min-w-0 flex-1 truncate text-muted-foreground">{at > 0 ? c.path.slice(0, at) : ""}</span>
			{c.added ? <span className="font-mono text-add">+{c.added}</span> : null}
			{c.removed ? <span className="font-mono text-del">−{c.removed}</span> : null}
		</ListboxItem>
	);
}

function prIcon(state: GitPrBrief["state"]) {
	if (state === "merged") return GitMergeIcon;
	if (state === "draft") return GitPullRequestDraftIcon;
	if (state === "closed") return GitPullRequestClosedIcon;
	return GitPullRequestIcon;
}

interface StackEntry {
	branch: string;
	parent: string;
	index: number;
	pr?: GitPrBrief;
	current: boolean;
}

/** Collect sibling branches in the same repo belonging to `git`'s stack, ordered root → tip. */
function collectStackEntries(git: GitBrief, repo: string | undefined): StackEntry[] {
	if (!git.stack) return [];
	const byBranch = new Map<string, GitBrief>();
	const add = (b: GitBrief | undefined) => {
		if (!b?.branch || b.gone) return;
		const prev = byBranch.get(b.branch);
		if (!prev || (!prev.pr && b.pr) || (!prev.stack && b.stack)) byBranch.set(b.branch, b);
	};
	add(git);
	if (repo) {
		add(store.folderGit(repo));
		for (const [agent, list] of store.conversations) {
			for (const c of list) {
				if (c.worktree?.repo === repo) add(store.worktreeGit(agent, c.session));
			}
		}
		for (const t of store.tabs) {
			if (t.kind === "chat" && t.worktree?.repo === repo) add(store.worktreeGit(t.agent, t.session));
		}
	}
	const parentOf = new Map<string, string>();
	for (const b of byBranch.values()) {
		if (b.branch && b.stack && b.stack.root === git.stack.root) parentOf.set(b.branch, b.stack.parent);
	}
	const inStack = new Set<string>();
	if (git.branch) {
		let cur: string | undefined = git.branch;
		while (cur && !inStack.has(cur)) {
			inStack.add(cur);
			cur = parentOf.get(cur);
		}
		for (const branch of parentOf.keys()) {
			const seen = new Set<string>();
			let cursor: string | undefined = branch;
			while (cursor && !seen.has(cursor)) {
				if (cursor === git.branch) {
					inStack.add(branch);
					break;
				}
				seen.add(cursor);
				cursor = parentOf.get(cursor);
			}
		}
	}
	const entries: StackEntry[] = [];
	for (const b of byBranch.values()) {
		if (!b.branch || !b.stack || !inStack.has(b.branch)) continue;
		entries.push({
			branch: b.branch,
			parent: b.stack.parent,
			index: b.stack.index,
			pr: b.pr,
			current: b.branch === git.branch,
		});
	}
	entries.sort((a, b) => a.index - b.index || a.branch.localeCompare(b.branch));
	return entries;
}

/** Pull request and stacked-branch details shown under the Changes header when available. */
export function ChangesGitDetail({ git, repo }: { git: GitBrief; repo?: string }) {
	const [stackOpen, setStackOpen] = useState(false);
	const pr = git.pr;
	const stack = git.stack && git.stack.size > 1 ? git.stack : undefined;
	if (!pr && !stack) return null;
	const PrIcon = pr ? prIcon(pr.state) : undefined;
	const prUrl = safeGitHubPrUrl(pr?.url);
	const prCiDot = ciDotTone(pr?.ci);
	const prCiText = ciTextTone(pr?.ci);
	const stackEntries = stack ? collectStackEntries(git, repo) : [];
	return (
		<div data-slot="changes-git-detail" className="flex flex-none flex-col gap-1 border-b border-line-soft px-2 py-1.5">
			{pr && PrIcon ? (
				<ItemGroup data-slot="changes-pr">
					<Item size="sm" className="flex-nowrap">
						<ItemMedia variant="icon">
							<PrIcon className={prTone(pr.state)} />
						</ItemMedia>
						<ItemContent className="min-w-0">
							<ItemTitle className="w-full min-w-0">
								<span className={cn("shrink-0 font-mono tabular-nums", prTone(pr.state))}>#{pr.number}</span>
								{pr.title ? <span className="min-w-0 truncate" title={pr.title}>{pr.title}</span> : null}
							</ItemTitle>
							<ItemDescription className="line-clamp-none">
								<span className="flex flex-wrap items-center gap-1.5">
									<Badge variant="secondary" data-slot="pr-state">
										<span className={prTone(pr.state)}>{pr.state}</span>
									</Badge>
									{pr.ci && prCiDot && prCiText ? (
										<Badge variant="secondary" data-slot="pr-ci">
											<span className={cn("size-1.5 shrink-0 rounded-full", prCiDot)} />
											<span className={prCiText}>{ciLabel(pr.ci)}</span>
										</Badge>
									) : null}
									{pr.base ? <PanelValue value={pr.base}><span className="truncate font-mono text-xs">→ {pr.base}</span></PanelValue> : null}
								</span>
							</ItemDescription>
						</ItemContent>
						{prUrl ? (
							<ItemActions>
								<HoverTooltip>
									<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => void bridge.open(prUrl)} data-action="open-pr" aria-label={`Open PR #${pr.number} on GitHub`} />}>
										<ExternalLinkIcon />
									</TooltipTrigger>
									<TooltipContent>Open PR #{pr.number} on GitHub</TooltipContent>
								</HoverTooltip>
							</ItemActions>
						) : null}
					</Item>
				</ItemGroup>
			) : null}
			{stack ? (
				<Collapsible open={stackOpen} onOpenChange={setStackOpen} data-slot="changes-stack">
					<CollapsibleTrigger render={<Button variant="ghost" size="xs" className="w-full justify-start" data-action="toggle-stack" />}>
						{stackOpen ? <ChevronDownIcon data-icon="inline-start" /> : <ChevronRightIcon data-icon="inline-start" />}
						<span>Stack</span>
						<Badge variant="secondary" data-slot="stack-position">
							<span className="font-mono tabular-nums">{stack.index}/{stack.size}</span>
						</Badge>
						<span className="min-w-0 truncate font-mono text-muted-foreground" title={stack.root}>on {stack.root}</span>
					</CollapsibleTrigger>
					<CollapsibleContent>
						<ul className="flex flex-col gap-1 px-2 py-1">
							{stackEntries.map((entry) => {
								const entryCi = ciDotTone(entry.pr?.ci);
								return (
									<li
										key={entry.branch}
										data-slot="stack-entry"
										data-branch={entry.branch}
										data-current={entry.current || undefined}
										className={cn(
											"flex items-center gap-1.5 rounded-md px-2 text-xs",
											entry.current ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
										)}
									>
										<span className="shrink-0 font-mono text-muted-foreground tabular-nums">{entry.index}</span>
										<PanelValue className="flex-1 gap-1 font-mono" value={`${entry.parent} ← ${entry.branch}`}>
											<span className="max-w-2/5 truncate text-muted-foreground">{entry.parent}</span>
											<span className="shrink-0 text-muted-foreground">←</span>
											<span className="truncate">{entry.branch}</span>
										</PanelValue>
										{entry.pr ? (
											<span data-slot="stack-entry-pr" className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
												<span className={prTone(entry.pr.state)}>#{entry.pr.number}</span>
												{entryCi ? <span data-slot="stack-entry-ci" className={cn("size-1.5 shrink-0 rounded-full", entryCi)} aria-label={ciLabel(entry.pr.ci!)} /> : null}
											</span>
										) : null}
									</li>
								);
							})}
						</ul>
					</CollapsibleContent>
				</Collapsible>
			) : null}
		</div>
	);
}

/** What differs from the last commit, from where a worktree's branch left its base, or from before the owner's last message. */
function Changes({ tab, range, openFile, onSinceBase }: { tab: Tab; range: ChangesRange; openFile: (file: string) => void; onSinceBase: () => void }) {
	const isPeer = tab.kind === "peer-chat";
	const session = tab.viewSession;
	const turn = range === "turn";
	const base = range === "base" ? ("base" as const) : undefined;
	const list = useLoad(async () => (turn ? { ...(await api.turn(tab.agent, session)), repo: true, branch: undefined as string | undefined, worktree: undefined, since: undefined } : { ...(await api.changes(tab.agent, session, base, tab.viewFolder)), note: undefined as string | undefined, prompt: undefined as string | undefined }), [tab.key, session, tab.viewFolder, tab.codeTick, range]);
	const [file, setFile] = useState<string>();
	const diff = useLoad(async () => (file ? (turn ? api.turnDiff(tab.agent, session, file) : api.diff(tab.agent, session, file, base, tab.viewFolder)) : undefined), [tab.key, session, tab.viewFolder, file, tab.codeTick, range]);
	useEffect(() => setFile(undefined), [tab.key, tab.viewFolder, range]);
	const data = list.data;
	const top = (data as { top?: string } | undefined)?.top;
	const git = !turn && !isPeer ? (tab.worktree ? store.worktreeGit(tab.agent, tab.session) : (tab.folder ? store.folderGit(tab.folder) : undefined) ?? (top ? store.folderGit(top) : undefined)) : undefined;
	const repo = tab.worktree?.repo ?? top ?? tab.folder;
	// A change is named from the top of its repository; a file is opened by its path in the folder.
	const inFolder = (p: string) => {
		const root = data?.root;
		const prefix = top && root && root !== top && root.startsWith(`${top}/`) ? `${root.slice(top.length + 1)}/` : "";
		return prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p;
	};
	if (list.error) return <Empty><EmptyHeader><EmptyMedia variant="icon">{turn ? <Undo2Icon /> : <GitBranchIcon />}</EmptyMedia><EmptyTitle>{turn ? "Could not load the last message" : "No changes to show"}</EmptyTitle><EmptyDescription>{list.error}</EmptyDescription></EmptyHeader></Empty>;
	if (!data) return <div className="flex flex-col">{Array.from({ length: 5 }, (_, i) => <ChangeRow key={i} skeleton />)}</div>;
	if (!turn && !data.repo) return <Empty><EmptyHeader><EmptyMedia variant="icon"><GitBranchIcon /></EmptyMedia><EmptyTitle>Not a git repository</EmptyTitle><EmptyDescription>This conversation's folder has no git history, so there are no changes to show. The Files view lists the files.</EmptyDescription></EmptyHeader></Empty>;
	if (file)
		return (
			<>
				<div className={SUB}>
					<HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => setFile(undefined)} data-action="back" aria-label="Back to the list"><ChevronLeftIcon /></Button>} /><TooltipContent>Back to the list</TooltipContent></HoverTooltip>
					<PathCrumbs path={file} />
					<Button variant="ghost" size="xs" data-action="edit" onClick={() => openFile(inFolder(file))}><PencilIcon data-icon="inline-start" />Edit</Button>
				</div>
				<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade"><ScrollContent className="flex min-h-full flex-col">{diff.data ? <><Diff text={diff.data.diff || "No difference."} />{diff.data.truncated ? <p className="px-3 py-2.5 text-sm text-muted-foreground select-text">… the rest of this diff is too long to show.</p> : null}</> : diff.error ? <Empty><EmptyHeader><EmptyMedia variant="icon"><GitBranchIcon /></EmptyMedia><EmptyTitle>Could not show this diff</EmptyTitle><EmptyDescription>{diff.error}</EmptyDescription></EmptyHeader></Empty> : <LinesSkeleton />}</ScrollContent><ScrollBar orientation="horizontal" /></ScrollArea>
			</>
		);
	return (
		<>
			<div className={SUB} data-slot="changes-head" data-range={range} data-ahead={turn ? undefined : data.worktree?.ahead}>
				{turn ? <><Undo2Icon className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{data.prompt ? `Since “${short(oneLine(data.prompt), 60)}”` : "Since your last message"}</span>{!isPeer && data.files.length ? <Button variant="outline" size="xs" onClick={() => void store.undo(tab, false)}>Undo</Button> : null}</> : <><GitBranchIcon className="size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{data.branch || "no branch"}{data.since ? ` · since ${shortBase(data.since.base)} (${data.since.sha.slice(0, 7)})` : data.worktree ? ` · ${data.worktree.ahead} ahead of ${data.worktree.base}${data.worktree.behind ? `, ${data.worktree.behind} behind` : ""}` : ""} · {data.files.length ? plural(data.files.length, "changed file") : "clean"}</span>{!isPeer && data.worktree ? <Button variant="outline" size="xs" data-action="worktree" onClick={() => void store.worktreeMenu(tab)}>{data.worktree.ahead && !data.worktree.dirty ? "Merge…" : "Worktree…"}</Button> : !isPeer && tab.folder && !tab.session.endsWith("~u") ? <HoverTooltip><TooltipTrigger render={<Button variant="outline" size="xs" data-action="worktree" onClick={() => void store.makeWorktree(tab)}>Worktree</Button>} /><TooltipContent>Move this conversation into a git worktree</TooltipContent></HoverTooltip> : null}</>}
				<HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={list.reload} data-action="refresh" aria-label="Refresh"><RotateCwIcon /></Button>} /><TooltipContent>Refresh</TooltipContent></HoverTooltip>
			</div>
			<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade"><ScrollContent className="flex min-h-full flex-col">
				{git ? <ChangesGitDetail git={git} repo={repo} /> : null}
				{data.note ? <p className="px-3 py-2.5 text-sm wrap-anywhere text-muted-foreground select-text">{data.note}</p> : null}
				{data.files.length ? <Listbox aria-label={turn ? "Files the last message changed" : base ? "Files the branch changed" : "Changed files"} className="outline-none" {...LISTBOX} onValueChange={onPick(setFile)}>{data.files.map((c) => <ChangeRow key={c.path} c={c} />)}</Listbox> : <Empty><EmptyHeader><EmptyMedia variant="icon"><CheckIcon /></EmptyMedia><EmptyTitle>{turn ? "The last message changed no files" : data.since ? `Nothing changed since ${shortBase(data.since.base)}` : "Nothing changed since the last commit"}</EmptyTitle>{!turn && !data.since && data.worktree && data.worktree.ahead > 0 ? <EmptyDescription>{plural(data.worktree.ahead, "commit")} ahead of {shortBase(data.worktree.base)}.</EmptyDescription> : null}</EmptyHeader>{!turn && !data.since && data.worktree && data.worktree.ahead > 0 ? <EmptyContent><Button variant="outline" size="sm" data-action="since-base" className="max-w-full" onClick={onSinceBase}>Show since <span className="truncate" title={data.worktree.base}>{shortBase(data.worktree.base)}</span></Button></EmptyContent> : null}</Empty>}
				{data.more ? <p className="px-3 py-2.5 text-sm text-muted-foreground select-text">… and more.</p> : null}
			</ScrollContent></ScrollArea>
		</>
	);
}

interface TreeState {
	open: Set<string>;
	dirs: Map<string, Array<{ name: string; dir: boolean; size: number }>>;
	/** Why a folder could not be read, by folder, so a failed read is not taken for an empty folder. */
	failed: Map<string, string>;
	/** The rows selected in the tree and the search results, for the menu and the keys (`useFileActions`). */
	selected: string[];
	/** Whether the search looks inside files too, besides their names. */
	contents: boolean;
	/** The Markdown file in Edit or Source mode. Switching between dock and sheet remounts the view, not the file. */
	editing?: string;
	/** What was typed in a file and not saved, and what it was typed over, by file. Kept here and not in the editor's
	 *  state because the panel's body is mounted again when the window crosses the width where it becomes a sheet. */
	edits: Map<string, { draft?: string; base?: string }>;
}
const trees = new Map<string, TreeState>();
const panelKey = (tab: Tab) => `${store.service.host ?? ""}\0${store.home ?? ""}\0${tab.key}`;
const treeKey = (tab: Tab) => `${panelKey(tab)}\0${tab.folder ?? tab.workspace ?? ""}`;
function treeOf(tab: Tab): TreeState {
	const key = treeKey(tab);
	const cached = trees.get(key);
	if (cached) return cached;
	// Keep unsaved edits across panel remounts, but don't hold every closed conversation's directory listings.
	const open = new Set(store.tabs.map(treeKey));
	for (const [k, tree] of trees) if (!open.has(k) && !tree.edits.size) trees.delete(k);
	const tree: TreeState = { open: new Set(), dirs: new Map(), failed: new Map(), selected: [], contents: false, edits: new Map() };
	trees.set(key, tree);
	return tree;
}

/** What a row of the tree or the search results does on a press, besides being selected: shared by both. */
interface Rows {
	pick: (file: string) => void;
	isCut: (path: string) => boolean;
	/** A touch screen, where a double tap is not a habit: a tap opens a file. */
	coarse: boolean;
	/** git's color for a path (`gitTones`). */
	tone: (path: string, dir?: boolean) => string | undefined;
	/** One of the agent's own files, which pine reads as instructions: drawn grey. */
	own: (path: string) => boolean;
}
const held = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }) => e.shiftKey || e.metaKey || e.ctrlKey || e.altKey;

/**
 * The folder's files as a tree. A click selects a row (Shift adds the rows between, ⌘ or Ctrl one more), a
 * double click or Enter opens a file, a click or Enter opens and closes a folder: as in an editor's tree.
 */
function FileTree({ tab, tick, rows, select, isDir, redraw }: { tab: Tab; tick: number; rows: Rows; select: (paths: string[]) => void; isDir: (path: string) => boolean; redraw: () => void }) {
	const state = treeOf(tab);
	const entries = state.dirs.get("");
	const failed = state.failed.get("");
	const toggle = (full: string) => (state.open.has(full) ? state.open.delete(full) : state.open.add(full), redraw());
	return (
		<>
			{failed ? <Empty><EmptyHeader><EmptyMedia variant="icon"><FolderIcon /></EmptyMedia><EmptyTitle>Could not read this folder</EmptyTitle><EmptyDescription>{failed}</EmptyDescription></EmptyHeader></Empty> : null}
			{entries && !entries.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><FolderIcon /></EmptyMedia><EmptyTitle>This folder is empty</EmptyTitle></EmptyHeader></Empty> : null}
			<Tree
				aria-label="Files"
				className="outline-none"
				mode="multiple"
				value={state.selected}
				onValueChange={(v, details) => {
					const next = Array.isArray(v) ? v : [];
					// `@ui-sdk` Tree toggles on every press in `mode="multiple"`; match Finder/VS Code so a
					// plain click or Enter selects only that row, while Shift extends, ⌘/Ctrl toggles, and Space toggles.
					if (details.reason === "item-press") {
						const ev = details.event;
						const plainClick = ev instanceof MouseEvent && !held(ev);
						const plainEnter = ev instanceof KeyboardEvent && ev.key === "Enter" && !held(ev);
						if (plainClick || plainEnter) {
							const at = (ev.target instanceof Element ? ev.target : undefined)?.closest("[data-path]")?.getAttribute("data-path");
							if (at) return select([at]);
						}
					}
					select(next);
				}}
				expanded={[...state.open]}
				onExpandedChange={(open) => ((state.open = new Set(open)), redraw())}
				expandOnPress={false}
				onAction={(full, { event }) => {
					// A click that adds to the selection does only that; Enter or a plain click opens a folder, Enter opens a file.
					const key = event instanceof KeyboardEvent;
					if (!key && event instanceof MouseEvent && held(event)) return;
					if (isDir(full)) return toggle(full);
					if (key || rows.coarse) rows.pick(full);
				}}
			>
				<Dir tab={tab} dir="" depth={0} tick={tick} onLoad={redraw} rows={rows} />
			</Tree>
		</>
	);
}

/** A folder's rows in the tree, read when it opens; `onLoad` redraws the tree around once they are read. */
function Dir({ tab, dir, depth, tick, onLoad, rows }: { tab: Tab; dir: string; depth: number; tick: number; onLoad: () => void; rows: Rows }) {
	const state = treeOf(tab);
	const session = tab.viewSession;
	const read = useLoad(() => api.tree(tab.agent, session, dir, tab.viewFolder), [tab.key, session, tab.viewFolder, dir, tick]);
	useEffect(() => {
		if (read.loading) return;
		if (read.data) state.dirs.set(dir, read.data.entries), state.failed.delete(dir);
		else state.failed.set(dir, read.error ?? ""), state.dirs.delete(dir);
		onLoad();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [read.loading, read.data, read.error]);
	const failed = state.failed.get(dir);
	if (failed && dir) return <p className="py-2.5 pr-3 text-sm wrap-anywhere text-muted-foreground select-text" style={indentOf(depth)}>{failed}</p>;
	if (failed !== undefined) return null;
	const entries = state.dirs.get(dir);
	if (!entries) return <>{Array.from({ length: dir ? 2 : 6 }, (_, i) => <DirRow key={i} depth={depth} skeleton />)}</>;
	return (
		<>
			{entries.map((e) => {
				const full = dir ? `${dir}/${e.name}` : e.name;
				const open = state.open.has(full);
				return (
					<TreeItem key={full} value={full} label={e.name} branch={e.dir} className={TREE_ITEM} data-path={full} onDoubleClick={e.dir ? undefined : (ev: React.MouseEvent) => held(ev) || rows.pick(full)}>
						<DirRow name={e.name} path={full} dir={e.dir} size={e.size} depth={depth} open={open} active={store.codeFile(tab.key) === full} cut={rows.isCut(full)} tone={rows.tone(full, e.dir)} own={!e.dir && rows.own(full)} />
						{e.dir ? <TreeGroup>{open ? <Dir tab={tab} dir={full} depth={depth + 1} tick={tick} onLoad={onLoad} rows={rows} /> : null}</TreeGroup> : null}
					</TreeItem>
				);
			})}
		</>
	);
}

export { isMarkdownFile };

/** What a file's text comes with when it is read: how large it is, and why it is not shown or not changed where it is not. */
export type FileRead = { text?: string; size: number; mtime?: number; binary: boolean; truncated: boolean; secret?: true; locked?: "settings" | "pine" };

const PdfViewer = lazy(() => import("./PdfViewer.tsx"));

/**
 * Where the file of a file view lies, and how it is read and saved: a conversation's folder (the side panel), or
 * pine's home (the Files tab). One view shows both, so that a file reads, changes and saves the same in either.
 */
export interface FileSource {
	/** What the file's unsaved text is kept under, with the files of the same place. */
	edits: Map<string, { draft?: string; base?: string }>;
	read(file: string): Promise<FileRead>;
	/** Raw bytes of a single file, for inline previews that need the full file (such as PDFs). */
	readBytes?(file: string): Promise<Uint8Array>;
	write(file: string, text: string): Promise<unknown>;
	/** The address a picture, a video or a sound of that place is shown from. */
	media(file: string): string;
	/** Conversation context so relative workspace media inside rendered Markdown loads safely. */
	where?: Where;
	/** The folder the files lie in, on a computer that can show one in its file manager. */
	root?: string;
	/** Whether files live on this computer (false for SSH/remote environments and paired peer chats). */
	local?: boolean;
	/** Download this file when viewing a remote environment (replaces Show in Finder). */
	download?: (file: string) => Promise<boolean>;
	/** Share this file through the device's native share sheet. */
	share?: (file: string, anchor?: ShareAnchor) => Promise<void>;
	/** Counts up when the files may have changed: the file is read again. */
	tick: number;
	/** After a save: whatever else shows the place reads it again. */
	saved(): void;
	/** A picture or a video takes the room of the pane, where the pane has a height of its own. */
	fill?: boolean;
}

/** Why a file is shown and not changed, for the badge's tooltip. */
const LOCKED = {
	settings: "pine's configuration. Change it in Settings, where pine checks what you set.",
	pine: "A file pine keeps itself. It is shown as it is and not changed here.",
};

/** A conversation's folder as the place of a file view. */
const conversationFiles = (tab: Tab): FileSource => {
	const session = tab.viewSession;
	const folder = tab.viewFolder;
	return {
		edits: treeOf(tab).edits,
		read: (file) => api.file(tab.agent, session, file, folder),
		readBytes: (file) => api.fileBytes(tab.agent, session, file, folder),
		write: (file, text) => api.writeFile(tab.agent, session, file, text, folder),
		media: (file) => media.workspace(tab.agent, file, session, folder),
		where: { agent: tab.agent, session, folder, localFiles: tab.kind === "chat" ? true : undefined },
		root: tab.folder ?? tab.workspace,
		local: store.local && !store.remote && tab.kind !== "peer-chat",
		download: (file) => downloadFromView(`${agentBasePath(tab.agent)}/view/download`, { session, folder, paths: [file] }, file.slice(file.lastIndexOf("/") + 1)),
		share: async (file, anchor) => {
			await shareWorkspacePaths(tab, [file], () => false, tab.folder ?? tab.workspace, anchor);
		},
		tick: tab.codeTick,
		saved: () => (tab.codeTick++, tab.touch()),
	};
};

type MarkdownMode = "preview" | "edit";

/**
 * One file, to read and to change. What an agent changes meanwhile is shown unless the owner has typed: the file is
 * read again when its place says so (`tick`) and whenever anything may have changed on disk (`store.diskTick`).
 */
export function FileView({ source, at, file, close, markdownMode }: {
	source: FileSource;
	at: string;
	file: string;
	close?: () => void;
	markdownMode?: [MarkdownMode, (mode: MarkdownMode) => void];
}) {
	useModel(DISK);
	const disk = useLoad(() => source.read(file), [at, file, source.tick, store.diskTick]);
	const edits = source.edits;
	const [, redraw] = useState(0);
	const edit = (patch: { draft?: string; base?: string }) => (edits.set(file, { ...edits.get(file), ...patch }), redraw((n) => n + 1));
	const { draft, base } = edits.get(file) ?? {};
	const setDraft = (draft?: string) => edit({ draft });
	const setBase = (base?: string) => edit({ base });
	const [saving, setSaving] = useState(false);
	const [downloading, setDownloading] = useState(false);
	const [sharing, setSharing] = useState(false);
	const shareBtnRef = useRef<HTMLButtonElement>(null);
	const binaryShareBtnRef = useRef<HTMLButtonElement>(null);
	const markdownFile = isMarkdownFile(file);
	const localMode = useState<MarkdownMode>("preview");
	const [mode, setMode] = markdownMode ?? localMode;
	// By its name a picture, a video or a sound, unless it turned out to be text, missing, or to hold a secret.
	const kind = disk.error || (disk.data && (disk.data.secret || !disk.data.binary)) ? undefined : mediaKind(file);
	// PDFs can be either binary or ASCII-only in their first 8 KB (uncompressed streams), so match both.
	const isPdf = Boolean(
		!kind &&
		!disk.error &&
		disk.data &&
		!disk.data.secret &&
		source.readBytes &&
		/\.pdf$/i.test(file) &&
		(disk.data.binary || disk.data.text?.slice(0, 1024).includes("%PDF-")),
	);
	const text = disk.data?.text;
	const locked = disk.data?.locked;
	const dirty = draft !== undefined && draft !== base;
	const shown = !kind && !isPdf && !disk.error && disk.data && !disk.data.binary && !disk.data.secret;
	useEffect(() => () => {
		const current = edits.get(file);
		if (current?.draft === undefined || current.draft === current.base) edits.delete(file);
	}, [edits, file]);
	// What is on disk becomes what the editor shows, as long as nothing was typed.
	useEffect(() => {
		if (text !== undefined && !dirty) edit({ base: text, draft: undefined });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [text]);
	// Leaving the file gives up what was typed in it.
	const leave = () => (edits.delete(file), close?.());
	const save = async () => {
		if (!dirty || saving || !shown || locked || disk.data?.truncated) return;
		setSaving(true);
		try {
			await source.write(file, draft!);
			if (edits.has(file)) setBase(draft);
			source.saved();
			store.flash(`Saved ${file}.`, "good", 1800);
		} catch (e) {
			store.flash(`Not saved: ${errText(e)}`, "bad");
		}
		setSaving(false);
	};
	useSignal("save", () => void save());
	// Leaving with what was typed and not saved is asked first.
	const [leaving, setLeaving] = useState(false);
	const changedOnDisk = dirty && text !== undefined && text !== base;
	const root = source.root;
	const local = source.local ?? (store.local && !store.remote);
	const canReveal = Boolean(root && local && !disk.error);
	const canDownload = !local && Boolean(source.download) && typeof bridge.download === "function" && !disk.data?.secret && !disk.error;
	const canShare = Boolean(source.share) && canShareFiles() && !disk.data?.secret && !disk.error;
	const doDownload = async () => {
		if (!source.download || downloading) return;
		setDownloading(true);
		try {
			await source.download(file);
		} finally {
			setDownloading(false);
		}
	};
	const doShare = async (anchor?: ShareAnchor) => {
		if (!source.share || sharing) return;
		setSharing(true);
		try {
			await source.share(file, anchor);
		} finally {
			setSharing(false);
		}
	};
	const ShareGlyph = shareIcon();
	const currentText = dirty ? draft! : (base ?? text ?? "");
	const previewMarkdown = Boolean(shown && markdownFile && mode === "preview");
	const fileDir = parentDirOf(file);
	const markdownWhere = useMemo<Where | undefined>(
		() => (source.where ? { ...source.where, baseDir: fileDir } : undefined),
		[source.where?.agent, source.where?.session, source.where?.folder, source.where?.localFiles, source.where?.home, source.where?.shareId, source.where?.guestShare, fileDir],
	);
	return (
		<>
			<div className={cn(SUB, "flex-wrap")} data-slot="file-view" data-path={file}>
				<div className="flex min-w-0 flex-1 basis-28 items-center gap-1.5">
					{close ? <HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => (dirty ? setLeaving(true) : leave())} data-action="back" aria-label="Back to the files"><ChevronLeftIcon /></Button>} /><TooltipContent>Back to the files</TooltipContent></HoverTooltip> : null}
					<ConfirmDialog open={leaving} onOpenChange={setLeaving} title={`Leave ${file} without saving your changes?`} confirmLabel="Leave" onConfirm={leave} />
					<PathCrumbs path={file}>{dirty ? <span role="img" aria-label="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-warn" /> : null}</PathCrumbs>
				</div>
				{disk.data?.truncated ? <Badge variant="secondary">too large to edit</Badge> : null}
				{locked && shown ? <HoverTooltip><TooltipTrigger render={<Badge variant="secondary" data-locked={locked} />}>read-only</TooltipTrigger><TooltipContent>{LOCKED[locked]}</TooltipContent></HoverTooltip> : null}
				{(kind || isPdf) && disk.data ? <Badge variant="secondary">{size(disk.data.size)}</Badge> : null}
				{(shown && (markdownFile || !locked)) || canReveal || canDownload || canShare ? (
					<div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
						{shown && markdownFile ? (
							<ToggleGroup aria-label="Markdown view" variant="outline" size="sm" value={[mode]} onValueChange={(v) => v[0] && setMode(v[0] as MarkdownMode)}>
								<ToggleGroupItem value="preview" data-mode="preview">Preview</ToggleGroupItem>
								<ToggleGroupItem value="edit" data-mode="edit">{disk.data!.truncated || locked ? "Source" : "Edit"}</ToggleGroupItem>
							</ToggleGroup>
						) : null}
						{canReveal ? <HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => void bridge.reveal(`${root}/${file}`)} aria-label={SHOW_IN[store.platform] ?? SHOW_IN.darwin}><ExternalLinkIcon /></Button>} /><TooltipContent>{SHOW_IN[store.platform] ?? SHOW_IN.darwin}</TooltipContent></HoverTooltip> : null}
						{canDownload ? <HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="download" disabled={downloading} onClick={() => void doDownload()} aria-label="Download"><DownloadIcon /></Button>} /><TooltipContent>Download</TooltipContent></HoverTooltip> : null}
						{canShare ? <HoverTooltip><TooltipTrigger render={<Button ref={shareBtnRef} variant="ghost" size="icon-xs" data-action="share" disabled={sharing} onClick={() => void doShare(anchorOf(shareBtnRef.current))} aria-label="Share"><ShareGlyph /></Button>} /><TooltipContent>Share</TooltipContent></HoverTooltip> : null}
						{!shown || locked ? null : <Button variant={dirty ? "default" : "ghost"} size="xs" data-action="save" disabled={!dirty || saving || disk.data?.truncated} onClick={() => void save()}><SaveIcon data-icon="inline-start" />Save</Button>}
					</div>
				) : null}
			</div>
			{changedOnDisk ? (
				<div className="p-2">
					<Alert className="flex flex-wrap items-center justify-between gap-2">
						<AlertDescription>This file changed on disk while you were typing.</AlertDescription>
						<Button variant="outline" size="xs" onClick={() => edit({ base: text, draft: undefined })}>Load the new version</Button>
					</Alert>
				</div>
			) : null}
			{/* The editor scrolls itself (CodeMirror draws only the lines in view): around it nothing scrolls. */}
			{kind === "image" ? (
				<ImageViewer key={`${at}:${file}`} src={source.media(file)} name={file} where={source.where} />
			) : kind && source.fill ? (
				<MediaFile kind={kind} src={source.media(file)} name={file} fill />
			) : isPdf && disk.data ? (
				<Suspense fallback={<LinesSkeleton rows={12} />}>
					<PdfViewer
						key={`${at}:${file}`}
						load={() => source.readBytes!(file)}
						size={disk.data.size}
						version={disk.data.mtime !== undefined ? `${disk.data.mtime}:${disk.data.size}` : String(disk.data.size)}
						name={file}
						fallbackActions={
							canDownload || canShare ? (
								<>
									{canDownload ? (
										<Button variant="outline" size="sm" data-action="download-binary" disabled={downloading} onClick={() => void doDownload()}>
											<DownloadIcon data-icon="inline-start" />
											Download
										</Button>
									) : null}
									{canShare ? (
										<Button ref={binaryShareBtnRef} variant="outline" size="sm" data-action="share-binary" disabled={sharing} onClick={() => void doShare(anchorOf(binaryShareBtnRef.current))}>
											<ShareGlyph data-icon="inline-start" />
											Share
										</Button>
									) : null}
								</>
							) : undefined
						}
					/>
				</Suspense>
			) : previewMarkdown ? (
				<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent className="flex min-h-full flex-col">
						<article data-slot="file-markdown" className="mx-auto w-full max-w-3xl px-5 py-4 text-read select-text [&_table]:wrap-break-word [&_table_:is(a,code)]:wrap-break-word">
							<Markdown text={currentText} where={markdownWhere} />
						</article>
					</ScrollContent>
				</ScrollArea>
			) : shown ? (
				<div className="flex min-h-0 flex-1 flex-col">
					<Editor file={file} text={currentText} readOnly={disk.data!.truncated || Boolean(locked)} scrollTop={store.scrollOf(`file:${at}:${file}`)} onScroll={(top) => store.setScroll(`file:${at}:${file}`, top)} onChange={setDraft} onSave={() => void save()} />
				</div>
			) : (
			<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade"><ScrollContent className="flex min-h-full flex-col">
				{kind ? (
					<MediaFile kind={kind} src={source.media(file)} name={file} />
				) : disk.error ? (
					<Empty><EmptyHeader><EmptyMedia variant="icon"><FileIcon /></EmptyMedia><EmptyTitle>Could not show this file</EmptyTitle><EmptyDescription>{disk.error}</EmptyDescription></EmptyHeader></Empty>
				) : !disk.data ? (
					<LinesSkeleton rows={12} />
				) : disk.data.secret ? (
					<Empty data-slot="home-secret"><EmptyHeader><EmptyMedia variant="icon"><LockIcon /></EmptyMedia><EmptyTitle>This file holds secrets</EmptyTitle><EmptyDescription>Keys, tokens and sign-ins are not shown in the app. Change them in Settings, or open the file in an editor of your own.</EmptyDescription></EmptyHeader></Empty>
				) : (
					<Empty>
						<EmptyHeader><EmptyMedia variant="icon"><FileIcon /></EmptyMedia><EmptyTitle>A binary file</EmptyTitle><EmptyDescription>{size(disk.data.size)}. It is not shown as text.</EmptyDescription></EmptyHeader>
						{canDownload || canShare ? (
							<EmptyContent className="flex-row flex-wrap justify-center gap-2">
								{canDownload ? (
									<Button variant="outline" size="sm" data-action="download-binary" disabled={downloading} onClick={() => void doDownload()}>
										<DownloadIcon data-icon="inline-start" />
										Download
									</Button>
								) : null}
								{canShare ? (
									<Button ref={binaryShareBtnRef} variant="outline" size="sm" data-action="share-binary" disabled={sharing} onClick={() => void doShare(anchorOf(binaryShareBtnRef.current))}>
										<ShareGlyph data-icon="inline-start" />
										Share
									</Button>
								) : null}
							</EmptyContent>
						) : null}
					</Empty>
				)}
			</ScrollContent></ScrollArea>
			)}
		</>
	);
}

function Files({ tab, file, setFile }: { tab: Tab; file?: string; setFile: (file?: string) => void }) {
	const state = treeOf(tab);
	const [manualTick, setManualTick] = useState(0);
	const tick = file ? 0 : tab.codeTick + manualTick;
	const [, redrawn] = useState(0);
	const redraw = () => redrawn((n) => n + 1);
	const [query, setQuery] = useState("");
	const [debouncedQuery, setDebouncedQuery] = useState("");
	useEffect(() => {
		const trimmed = query.trim();
		if (!trimmed) return void setDebouncedQuery("");
		const id = setTimeout(() => setDebouncedQuery(trimmed), 150);
		return () => clearTimeout(id);
	}, [query]);
	const q = query.trim();
	const session = tab.viewSession;
	// What git says of the folder's files, for the color of their icons; nothing where it is no repository.
	const git = useLoad(async () => file ? undefined : api.changes(tab.agent, session, undefined, tab.viewFolder).catch(() => undefined), [tab.key, session, tab.viewFolder, tick, Boolean(file)]);
	const tone = useMemo(() => gitTones(git.data), [git.data]);
	const coarse = useMediaQuery("(pointer: coarse)");
	const root = tab.folder ?? tab.workspace;
	const isDir = (full: string) => {
		const at = full.lastIndexOf("/");
		return Boolean(state.dirs.get(at > 0 ? full.slice(0, at) : "")?.find((e) => e.name === full.slice(at + 1))?.dir);
	};
	const select = (paths: string[]) => ((state.selected = paths), redraw());
	const actions = useFileActions({
		tab,
		root,
		isDir,
		open: setFile,
		selected: state.selected,
		select,
		changed: (moved, gone, reveal) => {
			const lost = (p: string) => gone.some((g) => p === g || p.startsWith(`${g}/`));
			const now = (p: string) => {
				for (const [from, to] of moved) if (p === from || p.startsWith(`${from}/`)) return to + p.slice(from.length);
				return p;
			};
			state.open = new Set([...state.open].filter((p) => !lost(p)).map(now));
			// The folders down to a new name are opened, so that it shows.
			for (let at = reveal ?? ""; at; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "") state.open.add(at);
			state.selected = state.selected.filter((p) => !lost(p)).map(now);
			const cur = store.codeFile(tab.key);
			if (cur) setFile(lost(cur) ? undefined : now(cur));
			for (const [p, typed] of [...state.edits]) {
				state.edits.delete(p);
				if (!lost(p)) state.edits.set(now(p), typed);
			}
			redraw();
		},
	});
	const rows: Rows = { pick: setFile, isCut: actions.isCut, coarse, tone, own: actions.own };
	useEffect(() => {
		if (state.editing !== file) state.editing = undefined;
		if (!file) return;
		let changed = false;
		for (let at = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""; at; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "") {
			if (!state.open.has(at)) {
				state.open.add(at);
				changed = true;
			}
		}
		if (state.selected.length !== 1 || state.selected[0] !== file) {
			state.selected = [file];
			changed = true;
		}
		if (changed) redraw();
	}, [state, file]);
	if (file) {
		const setMode = (mode: MarkdownMode) => {
			state.editing = mode === "edit" ? file : undefined;
			redraw();
		};
		return <FileView key={file} source={conversationFiles(tab)} at={tab.key} file={file} close={() => setFile(undefined)} markdownMode={[state.editing === file ? "edit" : "preview", setMode]} />;
	}
	const inside = state.contents ? "Search inside files too: on" : "Search inside files too";
	return (
		<>
			<div className={SUB}>
				<InputGroup>
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput data-field="find-file" aria-label={state.contents ? "Find a file by name or contents" : "Find a file"} placeholder={`Find a file${state.contents ? " or text" : ""}${root ? ` in ${tilde(root)}` : ""}`} value={query} onChange={(e) => setQuery(e.target.value)} />
					<InputGroupAddon align="inline-end">
						<HoverTooltip>
							<TooltipTrigger render={<InputGroupButton size="icon-xs" variant={state.contents ? "secondary" : "ghost"} aria-pressed={state.contents} aria-label="Search inside files too" onClick={() => ((state.contents = !state.contents), redraw())} />}>
								<TextSearchIcon />
							</TooltipTrigger>
							<TooltipContent>{inside}</TooltipContent>
						</HoverTooltip>
					</InputGroupAddon>
				</InputGroup>
				<HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => setManualTick((n) => n + 1)} data-action="refresh" aria-label="Refresh"><RotateCwIcon /></Button>} /><TooltipContent>Refresh</TooltipContent></HoverTooltip>
			</div>
			<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				{/* A right click beside the rows is about the folder itself: new files go to its top. */}
				<ScrollContent className="flex min-h-full flex-col" onContextMenu={(e) => void actions.menu(e)} onKeyDown={actions.keys} onCopy={actions.onCopy} onCut={actions.onCut} onPaste={actions.onPaste}>
					{!q ? (
						<FileTree tab={tab} tick={tick} rows={rows} select={select} isDir={isDir} redraw={redraw} />
					) : q !== debouncedQuery ? (
						<Pulse label="Loading" className="m-auto" />
					) : (
						<FileMatches key={`${state.contents}:${q}`} tab={tab} tick={tick} query={q} rows={rows} select={select} />
					)}
				</ScrollContent>
			</ScrollArea>
			{actions.dialog}
		</>
	);
}

/** Keyed by query and scope: a refresh keeps the same results, a new search never offers the old ones. */
function FileMatches({ tab, tick, query, rows, select }: { tab: Tab; tick: number; query: string; rows: Rows; select: (paths: string[]) => void }) {
	const { contents, selected } = treeOf(tab);
	const found = useLoad(async () => {
		// Names first. A file found both ways shows its matching line.
		const [names, texts] = await Promise.all([api.find(tab.agent, tab.viewSession, query, tab.viewFolder), contents ? api.grep(tab.agent, tab.viewSession, query, tab.viewFolder) : undefined]);
		const matches = new Map(names.files.map((path) => [path, { path, line: 0, text: "" }]));
		for (const t of texts?.files ?? []) matches.set(t.path, t);
		return [...matches.values()];
	}, [tab.key, tab.viewFolder, query, contents, tick]);
	if (!found.data && found.loading) return <Pulse label="Loading" className="m-auto" />;
	if (!found.data?.length) return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon"><SearchIcon /></EmptyMedia>
				<EmptyTitle>{found.error !== undefined ? "Could not search files" : contents ? "No file name or contents match" : "No matching files"}</EmptyTitle>
				{found.error ? <EmptyDescription>{found.error}</EmptyDescription> : null}
			</EmptyHeader>
		</Empty>
	);
	return (
		<Listbox
			aria-label="Matching files"
			className="outline-none"
			multiple
			activation="automatic"
			value={selected}
			onValueChange={(v) => select(Array.isArray(v) ? v : [])}
			onKeyDown={(e) => {
				// Enter opens the row that has the keyboard, as in the tree.
				const at = (e.target as Element).closest("[data-path]")?.getAttribute("data-path");
				if (e.key === "Enter" && !held(e) && at) (e.preventDefault(), rows.pick(at));
			}}
		>
			{found.data.map((f) => (
				<ListboxItem key={f.path} value={f.path} label={f.path} data-path={f.path} title={f.path} className={cn(rowClass(), rows.isCut(f.path) && "opacity-50")} onDoubleClick={(e) => held(e) || rows.pick(f.path)} onClick={rows.coarse ? () => rows.pick(f.path) : undefined}>
					<FileKind name={f.path.slice(f.path.lastIndexOf("/") + 1)} tone={rows.tone(f.path)} />
					<span className={cn(f.line ? "max-w-3/5 shrink-0 truncate" : "min-w-0 truncate", rows.own(f.path) && "text-muted-foreground")}>{f.path}</span>
					{f.line ? <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{f.line}: {f.text}</span> : null}
				</ListboxItem>
			))}
		</Listbox>
	);
}

/** What the conversation's commands left running, and the way to stop each. */
function Running({ tab }: { tab: Tab }) {
	if (!tab.programsRead) return <LinesSkeleton rows={3} />;
	if (!tab.programs.length) return <Empty><EmptyHeader><EmptyMedia variant="icon"><PlayIcon /></EmptyMedia><EmptyTitle>Nothing is running</EmptyTitle><EmptyDescription>A dev server or watcher that the agent starts keeps running after the agent is done. You can see it here and stop it.</EmptyDescription></EmptyHeader></Empty>;
	return (
		<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade"><ScrollContent className="flex min-h-full flex-col">
			<ItemGroup className="p-2">
			{tab.programs.map((p, i) => (
				<Fragment key={p.id}>
				{i ? <ItemSeparator /> : null}
				<div role="listitem" className="flex flex-col gap-1">
					<Item size="sm">
						<ItemMedia>
							<span className="size-2 rounded-full bg-primary" />
						</ItemMedia>
						<ItemContent className="min-w-0 basis-40">
							<ItemTitle className="line-clamp-none max-w-full"><code className="font-mono wrap-anywhere select-text">{p.command}</code></ItemTitle>
							<ItemDescription className="line-clamp-none">
								running for {clock(p.seconds)} · {plural(p.processes, "process", "processes")}
								{p.background ? " · in the background" : null}
							</ItemDescription>
						</ItemContent>
						<ItemActions className="max-w-full flex-wrap">
							{p.ports.map((port) => (
								<HoverTooltip key={port}>
									<TooltipTrigger render={<Button variant="link" size="xs" onClick={() => void store.showInBrowser(tab, `http://localhost:${port}`)} />}>localhost:{port}</TooltipTrigger>
									<TooltipContent>Opens in the browser beside this conversation</TooltipContent>
								</HoverTooltip>
							))}
							{/* Stop, asked first. */}
							<ConfirmButton
								label="Stop"
								size="xs"
								action="stop"
								title={`Stop ${short(p.command, 80)}?`}
								confirmLabel="Stop"
								onConfirm={() => store.attempt(() => api.stopProgram(tab.agent, tab.session, p.id)).then(() => store.flash("Stopping…"))}
							/>
						</ItemActions>
					</Item>
					{p.output ? <Printed text={p.output} capped contentClassName={CODE_LINES} /> : null}
				</div>
				</Fragment>
			))}
			</ItemGroup>
		</ScrollContent></ScrollArea>
	);
}

/** A worktree's base as the header names it: a branch by its name, a commit by its short sha. */
const shortBase = (base: string) => (/^[0-9a-f]{40,}$/i.test(base) ? base.slice(0, 7) : base);

const RANGE_LABELS: Record<ChangesRange, string> = { base: "Since base", changes: "Uncommitted", turn: "Last turn" };

const CODE_TAB_LABELS: Record<CodeTabName, string> = {
	changes: "Changes",
	files: "Files",
	terminal: "Terminal",
	browser: "Browser",
	simulator: "Simulator",
	design: "Design",
	canvas: "Canvas",
	agent: "Agent",
	pinned: "Pinned",
	participants: "Participants",
	running: "Running",
	board: "Board",
};

/** Header bar height for each Code pane split group (h-10 = 2.5rem, matching SideSheet's 40px bar at 16px root). */
const codeBarHeight = () => 2.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
/** Hit strip width between split panes inside CodePanel (1px hairline centered inside a 5px seam outside HostedPage bounds). */
const CODE_GAP = 5;
/** Minimum dimensions per split group inside the Code pane. */
const CODE_MIN: dock.Least = { row: 160, column: 140 };
/** Band along the outer edges of a split Code pane for full-span edge splits. */
const CODE_OUTER_BAND = 28;

const CODE_DRAG_NONCE = Math.random().toString(36).slice(2);
const codeDragType = () => `application/x-pine-code-tab-${(store.windowId || CODE_DRAG_NONCE).toLowerCase()}`;
const isCodeDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(codeDragType());
const tabHalfOf = (e: React.DragEvent): "before" | "after" => {
	const r = e.currentTarget.getBoundingClientRect();
	return e.clientX < r.left + r.width / 2 ? "before" : "after";
};

interface CodeTabMeta {
	tab: Tab;
	isLiveShare: boolean;
	isPeer: boolean;
	browserAudio?: BrowserRoomAudio;
	counts: Partial<Record<CodeTabName, number>>;
	explicitCount: Partial<Record<CodeTabName, number>>;
}

function CodeTabItem({
	item,
	row,
	index,
	groupId,
	groupCount,
	end,
	meta,
	draggable,
	onDragStart,
	onDragEnd,
	onSplit,
}: {
	item: CodeTabName;
	row: CodeTabName[];
	index: number;
	groupId?: string;
	groupCount: number;
	end?: boolean;
	meta: CodeTabMeta;
	draggable: boolean;
	onDragStart?: (item: CodeTabName) => void;
	onDragEnd?: () => void;
	onSplit?: (item: CodeTabName, groupId: string, edge: dock.Edge) => void;
}) {
	const [over, setOver] = useState<"before" | "after" | false>(false);
	const drop = over || (end ? "after" : false);
	const count = meta.counts[item];
	const dataCount = item in meta.explicitCount ? meta.explicitCount[item] : count || undefined;
	const canSplit = Boolean(draggable && groupId && row.length > 1);
	const isSplit = Boolean(draggable && groupId && groupCount > 1);

	const trigger = (
		<TabsTrigger
			value={item}
			data-view={item}
			data-count={dataCount}
			data-drop={drop || undefined}
			draggable={draggable}
			className={cn(
				over && !end && "before:absolute before:inset-y-1 before:w-0.5 before:rounded-full before:bg-primary",
				over && (over === "after" ? (index === row.length - 1 ? "before:right-0" : "before:-right-1") : index === 0 ? "before:left-0" : "before:-left-1"),
			)}
			onClick={() => {
				if (groupId) store.focusCodeGroup(groupId, item);
			}}
			onDragStart={
				draggable
					? (e) => {
						e.stopPropagation();
						e.dataTransfer.setData(codeDragType(), item);
						e.dataTransfer.effectAllowed = "move";
						onDragStart?.(item);
					}
					: undefined
			}
			onDragEnd={
				draggable
					? (e) => {
						e.stopPropagation();
						onDragEnd?.();
					}
					: undefined
			}
			onDragOver={
				draggable && groupId
					? (e) => {
						if (!isCodeDrag(e)) return;
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "move";
						setOver(tabHalfOf(e));
					}
					: undefined
			}
			onDragLeave={draggable ? () => setOver(false) : undefined}
			onDrop={
				draggable && groupId
					? (e) => {
						const after = tabHalfOf(e) === "after";
						setOver(false);
						if (!isCodeDrag(e)) return;
						e.preventDefault();
						e.stopPropagation();
						const dragged = e.dataTransfer.getData(codeDragType());
						onDragEnd?.();
						if (isCodeTab(dragged)) store.putCodeTab(dragged, groupId, after ? row[index + 1] : item);
					}
					: undefined
			}
		>
			{CODE_TAB_LABELS[item]}
			{count ? <Badge variant="secondary">{count}</Badge> : null}
		</TabsTrigger>
	);

	const wrappedTrigger =
		canSplit || isSplit ? (
			<ContextMenu>
				<ContextMenuTrigger render={trigger} />
				<ContextMenuContent aria-label={`${CODE_TAB_LABELS[item]} tab`} className="min-w-44">
					{canSplit && groupId && onSplit ? (
						<ContextMenuGroup>
							<ContextMenuItem data-action="split-right" onClick={() => onSplit(item, groupId, "right")}>
								<Columns2Icon />
								Split Right
							</ContextMenuItem>
							<ContextMenuItem data-action="split-down" onClick={() => onSplit(item, groupId, "bottom")}>
								<Rows2Icon />
								Split Down
							</ContextMenuItem>
						</ContextMenuGroup>
					) : null}
					{canSplit && isSplit ? <ContextMenuSeparator /> : null}
					{isSplit && groupId ? (
						<ContextMenuGroup>
							<ContextMenuItem data-action="close-split" onClick={() => store.mergeCodeGroup(groupId)}>
								Close Split
							</ContextMenuItem>
							{groupCount > 2 ? (
								<ContextMenuItem data-action="reset-splits" onClick={() => store.unsplitCode()}>
									Reset Splits
								</ContextMenuItem>
							) : null}
						</ContextMenuGroup>
					) : null}
				</ContextMenuContent>
			</ContextMenu>
		) : (
			trigger
		);

	if (item === "browser" && !meta.isLiveShare) {
		return (
			<div className="flex h-full items-center">
				{wrappedTrigger}
				{meta.browserAudio ? (
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									draggable={false}
									data-action="mute-browser"
									data-muted={!meta.browserAudio.audible || undefined}
									aria-label={meta.browserAudio.audible ? "Mute browser audio" : "Unmute browser audio"}
									aria-pressed={!meta.browserAudio.audible}
									className={cn(meta.browserAudio.audible ? "text-info hover:text-info" : "text-muted-foreground")}
									onPointerDown={(e) => e.stopPropagation()}
									onDragStart={(e) => (e.preventDefault(), e.stopPropagation())}
									onClick={() => store.toggleConversationBrowserMute(meta.tab.agent, meta.tab.session)}
								/>
							}
						>
							{meta.browserAudio.audible ? <Volume2Icon /> : <VolumeXIcon />}
						</TooltipTrigger>
						<TooltipContent>{meta.browserAudio.audible ? "Mute browser audio" : "Unmute browser audio"}</TooltipContent>
					</HoverTooltip>
				) : null}
			</div>
		);
	}
	return wrappedTrigger;
}

function CodeGroupBar({
	groupId,
	items,
	front,
	groupCount,
	focused,
	dragging,
	meta,
	onDragStart,
	onDragEnd,
	onSplit,
}: {
	groupId: string;
	items: CodeTabName[];
	front: CodeTabName;
	groupCount: number;
	focused: boolean;
	dragging: boolean;
	meta: CodeTabMeta;
	onDragStart: (item: CodeTabName) => void;
	onDragEnd: () => void;
	onSplit: (item: CodeTabName, groupId: string, edge: dock.Edge) => void;
}) {
	const strip = useFileTabStrip(front, true);
	const [end, setEnd] = useState(false);
	const isSplit = groupCount > 1;
	const canSplit = items.length > 1;
	return (
		<div
			data-slot="code-group-bar"
			data-group={groupId}
			data-focus={focused || undefined}
			className="flex h-10 flex-none items-center gap-1.5 border-b border-line-soft bg-background px-2"
			onPointerDownCapture={() => {
				if (store.codeFocus !== groupId || codeTabOf(store.codeView) !== front) {
					store.focusCodeGroup(groupId, front);
				}
			}}
		>
			<ScrollArea className="flex min-w-0 flex-initial flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x">
				<ScrollContent className="min-w-fit pb-1.5">
					<Tabs value={front} onValueChange={(v) => v && store.setCodeView(store.codeViewForTab(v as CodeTabName))}>
						<TabsList ref={strip} variant="line" activateOnFocus>
							{items.map((item, i) => (
								<CodeTabItem
									key={item}
									item={item}
									row={items}
									index={i}
									groupId={groupId}
									groupCount={groupCount}
									end={end && i === items.length - 1}
									meta={meta}
									draggable
									onDragStart={onDragStart}
									onDragEnd={onDragEnd}
									onSplit={onSplit}
								/>
							))}
						</TabsList>
					</Tabs>
				</ScrollContent>
			</ScrollArea>
			{dragging ? (
				<span
					data-slot="code-row-end"
					className={cn("relative h-8 min-w-6 flex-1", end && "before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary")}
					onDragOver={(e) => {
						if (!isCodeDrag(e)) return;
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "move";
						setEnd(true);
					}}
					onDragLeave={() => setEnd(false)}
					onDrop={(e) => {
						setEnd(false);
						if (!isCodeDrag(e)) return;
						e.preventDefault();
						e.stopPropagation();
						const dragged = e.dataTransfer.getData(codeDragType());
						onDragEnd();
						if (isCodeTab(dragged)) store.putCodeTab(dragged, groupId);
					}}
				/>
			) : (
				<span className="min-w-0 flex-1" />
			)}
			{canSplit || isSplit ? (
				<div className="flex shrink-0 items-center gap-0.5">
					{canSplit ? (
						<DropdownMenu>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<DropdownMenuTrigger
											render={<Button variant="ghost" size="icon-xs" data-action="code-split" aria-label="Split pane" />}
										/>
									}
								>
									<Columns2Icon />
								</TooltipTrigger>
								<TooltipContent side="bottom">Split pane</TooltipContent>
							</HoverTooltip>
							<DropdownMenuContent align="end" className="min-w-44">
								<DropdownMenuGroup>
									<DropdownMenuItem data-action="split-right" onClick={() => onSplit(front, groupId, "right")}>
										<Columns2Icon />
										Split Right
									</DropdownMenuItem>
									<DropdownMenuItem data-action="split-down" onClick={() => onSplit(front, groupId, "bottom")}>
										<Rows2Icon />
										Split Down
									</DropdownMenuItem>
								</DropdownMenuGroup>
								{isSplit ? (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuGroup>
											<DropdownMenuItem data-action="reset-splits" onClick={() => store.unsplitCode()}>
												Reset Splits
											</DropdownMenuItem>
										</DropdownMenuGroup>
									</>
								) : null}
							</DropdownMenuContent>
						</DropdownMenu>
					) : null}
					{isSplit ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-xs"
										data-action="close-split"
										aria-label="Close split"
										onPointerDown={(e) => e.stopPropagation()}
										onClick={() => store.mergeCodeGroup(groupId)}
									/>
								}
							>
								<XIcon />
							</TooltipTrigger>
							<TooltipContent side="bottom">Close split</TooltipContent>
						</HoverTooltip>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** Resize divider between two Code pane split groups: 1px hairline at rest inside a 5px hit strip, 2px on hover/drag. */
function CodeEdge({ h, childIds }: { h: dock.Handle; childIds: string[] }) {
	const row = h.dir === "row";
	const by = (px: number) => store.resizeCodeSplit(h.split, childIds, dock.dragEdge(h.sizes, h.index, px, h.length, h.least), true);
	const drag = useRef<{ pointer: number; start: number; edge: dock.Handle; sizes: number[] }>(undefined);
	const resize = (e: React.PointerEvent<HTMLDivElement>) => {
		const held = drag.current;
		if (!held || held.pointer !== e.pointerId) return;
		const { edge } = held;
		if (e.type === "pointermove" || e.type === "pointerup") {
			const pos = edge.dir === "row" ? e.clientX : e.clientY;
			held.sizes = dock.dragEdge(edge.sizes, edge.index, pos - held.start, edge.length, edge.least);
		}
		const done = e.type !== "pointermove";
		if (done) drag.current = undefined;
		store.resizeCodeSplit(edge.split, childIds, held.sizes, done);
	};
	return (
		<div
			data-slot="code-dock-edge"
			data-split={h.split}
			role="separator"
			tabIndex={0}
			aria-label="Resize code pane split"
			aria-orientation={row ? "vertical" : "horizontal"}
			aria-valuenow={Math.round(100 * h.sizes.slice(0, h.index + 1).reduce((sum, s) => sum + s, 0))}
			onKeyDown={(e) => {
				const step = e.shiftKey ? 80 : 16;
				const keys: Record<string, number> = row ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step };
				if (!(e.key in keys)) return;
				e.preventDefault();
				by(keys[e.key]);
			}}
			title="Drag to resize split"
			className={cn(
				"absolute z-10 touch-none bg-background after:absolute after:bg-line-soft after:transition-colors hover:after:bg-ring/50 active:after:bg-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
				row
					? "cursor-col-resize after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:w-0.5 active:after:w-0.5"
					: "cursor-row-resize after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2 hover:after:h-0.5 active:after:h-0.5",
			)}
			style={{ left: h.rect.x, top: h.rect.y, width: h.rect.width, height: h.rect.height }}
			onPointerDown={(e) => {
				if (e.button !== 0 || drag.current) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				drag.current = { pointer: e.pointerId, start: row ? e.clientX : e.clientY, edge: h, sizes: h.sizes };
			}}
			onPointerMove={resize}
			onPointerUp={resize}
			onPointerCancel={resize}
			onLostPointerCapture={resize}
			onDoubleClick={() => store.resizeCodeSplit(h.split, childIds, childIds.map(() => 1), true)}
		/>
	);
}

/** Drag-to-split target overlay drawn over each group's body while a Code pane tab is dragged. */
function CodeDropZones({
	group,
	rect,
	sides,
	area,
	outerSplit,
	soleItem,
	draggedItem,
	onDropTab,
}: {
	group: string;
	rect: dock.Rect;
	sides: dock.Sides;
	area: dock.Rect;
	outerSplit: boolean;
	soleItem: boolean;
	draggedItem?: CodeTabName;
	onDropTab: (item: CodeTabName, to: { group: string; edge?: dock.Edge; outer?: boolean }) => void;
}) {
	const [zone, setZone] = useState<{ zone: dock.Zone; outer: boolean }>();
	const at = (e: React.DragEvent): { zone: dock.Zone; outer: boolean } => {
		const r = e.currentTarget.getBoundingClientRect();
		const x = rect.x + e.clientX - r.left;
		const y = rect.y + e.clientY - r.top;
		if (outerSplit) {
			const edge = dock.windowEdgeOf(sides, rect, area, x, y, CODE_OUTER_BAND);
			if (edge) return { zone: edge, outer: true };
		}
		if (soleItem) return { zone: "center", outer: false };
		return { zone: dock.zoneOf(rect, x, y), outer: false };
	};
	const whole = zone ? (zone.outer ? dock.windowRect(area, zone.zone as dock.Edge) : dock.zoneRect(rect, zone.zone)) : undefined;
	const mark = whole ? { x: whole.x - rect.x, y: whole.y - rect.y, width: whole.width, height: whole.height } : undefined;
	const tag = zone ? `${zone.outer ? "outer-" : ""}${zone.zone}` : undefined;
	return (
		<div
			data-slot="code-drop-zones"
			data-group={group}
			data-zone={tag}
			className="absolute z-20"
			style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
			onDragOver={(e) => {
				if (!isCodeDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = "move";
				const z = at(e);
				if (z.zone !== zone?.zone || z.outer !== zone?.outer) setZone(z);
			}}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setZone(undefined)}
			onDrop={(e) => {
				const z = at(e);
				setZone(undefined);
				if (!isCodeDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				const raw = e.dataTransfer.getData(codeDragType()) || draggedItem;
				if (!isCodeTab(raw)) return;
				onDropTab(raw, z.zone === "center" ? { group } : { group, edge: z.zone, outer: z.outer });
			}}
		>
			{mark ? <div className="pointer-events-none absolute rounded-lg bg-primary/15 ring-2 ring-primary/60 ring-inset transition-all duration-100" style={{ left: mark.x, top: mark.y, width: mark.width, height: mark.height }} /> : null}
		</div>
	);
}

/** Body of one Code pane tool tab, rendered at most once in the Code pane split tree. */
function CodeToolBody({
	item,
	tab,
	active,
	isLiveShare,
	isPeer,
	remoteHost,
	artifacts,
	artifactsCount,
	artifactsBytes,
	openFile,
	setFile,
	setView,
}: {
	item: CodeTabName;
	tab: Tab;
	active: boolean;
	isLiveShare: boolean;
	isPeer: boolean;
	remoteHost?: string;
	artifacts: ReturnType<typeof store.artifactsOf>;
	artifactsCount: number;
	artifactsBytes: number;
	openFile?: string;
	setFile: (file?: string) => void;
	setView: (v: CodeView) => void;
}) {
	if (item === "agent") return <AgentView tab={tab} />;
	if (item === "pinned") return <Pinned key={tab.agent} agent={tab.agent} active={active} />;
	if (item === "participants") return <ParticipantsPanel tab={tab} />;
	if (item === "changes") {
		const range = changesRange(store.lastChangesRange, tab) ?? "changes";
		return (
			<>
				{/* Which changes: all the worktree's branch did since its base, uncommitted work since HEAD, or what the owner's last message changed. */}
				<div className={SUB}>
					<ToggleGroup aria-label="Which changes" variant="outline" size="sm" className="flex-wrap" value={[range]} onValueChange={(v) => v[0] && setView(v[0] as CodeView)}>
						{changeRanges(tab).map((r) => <ToggleGroupItem key={r} value={r} data-range={r}>{RANGE_LABELS[r]}</ToggleGroupItem>)}
					</ToggleGroup>
				</div>
				{/* Keyed by range: a switch starts from the skeleton, never from the last range's rows. */}
				<Changes key={range} tab={tab} range={range} openFile={(f) => (setFile(f), setView("files"))} onSinceBase={() => setView("base")} />
			</>
		);
	}
	if (item === "files") {
		const filesView = store.filesView;
		if (isLiveShare) {
			return (
				<ArtifactsPanel
					artifacts={artifacts}
					resolveUrl={(id, inline) =>
						tab.liveShareId ? media.remoteShareArtifact(tab.liveShareId, id, inline) : media.artifact(id, inline)
					}
				/>
			);
		}
		if (isPeer || (filesView === "files" && openFile)) {
			return <Files key={treeKey(tab)} tab={tab} file={openFile} setFile={setFile} />;
		}
		return (
			<>
				<div className={SUB}>
					<ToggleGroup
						aria-label="Files view"
						variant="outline"
						size="sm"
						className="flex-wrap"
						value={[filesView]}
						onValueChange={(v) => v[0] && setView(v[0] as CodeView)}
					>
						<ToggleGroupItem value="files" data-files-view="workspace">Workspace</ToggleGroupItem>
						<ToggleGroupItem value="artifacts" data-files-view="shared">
							Shared data
							{artifactsCount ? <Badge variant="secondary">{artifactsCount}</Badge> : null}
						</ToggleGroupItem>
					</ToggleGroup>
					{filesView === "artifacts" && artifactsCount > 0 ? (
						<span className="ms-auto text-xs text-muted-foreground tabular-nums">{formatArtifactBytes(artifactsBytes)}</span>
					) : null}
				</div>
				{filesView === "artifacts" ? (
					<ArtifactsPanel
						artifacts={artifacts}
						resolveUrl={(id, inline, entry) => media.artifact(id, inline, entry)}
						onReveal={store.local && !remoteHost && typeof bridge.reveal === "function" ? (p) => void bridge.reveal(p) : undefined}
						revealLabel={SHOW_IN[store.platform] ?? SHOW_IN.darwin}
						showHeader={false}
					/>
				) : (
					<Files key={treeKey(tab)} tab={tab} file={openFile} setFile={setFile} />
				)}
			</>
		);
	}
	if (item === "board") return <BoardTab tab={tab} />;
	if (item === "browser") return <BrowserView key={panelKey(tab)} tab={tab} active={active} />;
	if (item === "simulator") return <SimulatorView key={panelKey(tab)} tab={tab} active={active} />;
	if (item === "design") return isLiveShare ? <LiveShareDesignPanel key={panelKey(tab)} tab={tab} /> : <DesignPanel key={panelKey(tab)} tab={tab} active={active} />;
	if (item === "canvas") return <CanvasPanel key={panelKey(tab)} tab={tab} active={active} />;
	if (item === "terminal") {
		return remoteHost ? (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon"><SquareTerminalIcon /></EmptyMedia>
					<EmptyTitle>No terminal here</EmptyTitle>
					<EmptyDescription>The terminal is a shell on this computer, but this conversation works on {remoteHost}. Open a terminal there with ssh.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		) : (
			<TerminalView key={tab.key} tab={tab} active={active} />
		);
	}
	return <Running tab={tab} />;
}

export function CodePanel({ tab, active = true }: { tab: Tab; active?: boolean }) {
	useModel(tab);
	useModel(store);
	useModel(BROWSER_AUDIO);
	const [, redraw] = useState(0);
	const [dragging, setDragging] = useState<CodeTabName>();
	const [room, setRoom] = useState<{ width: number; height: number }>();
	const mountedToolsRef = useRef<Set<CodeTabName>>(new Set());
	const measure = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		const update = (width: number, height: number) => {
			if (width <= 0 || height <= 0) return;
			setRoom((was) => (was && was.width === width && was.height === height ? was : { width, height }));
		};
		const rect = el.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) update(rect.width, rect.height);
		const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width, entry.contentRect.height));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const isPeer = tab.kind === "peer-chat";
	const isLiveShare = tab.kind === "live-share";
	const liveShare = isLiveShare && tab.liveShareId ? store.remoteShareOf(tab.liveShareId) : undefined;
	const canLiveShareBoard = Boolean(isLiveShare && store.canLiveShareBoard(liveShare));
	const browserAudio = !isPeer && !isLiveShare ? store.browserAudioOf(tab.agent, tab.session) : undefined;
	const rawView = store.codeView;
	const view: CodeView = isLiveShare
		? rawView === "canvas" || rawView === "design" || rawView === "files" || rawView === "artifacts" || (rawView === "board" && canLiveShareBoard)
			? rawView
			: "participants"
		: isPeer && (rawView === "pinned" || rawView === "design" || rawView === "canvas" || rawView === "running" || rawView === "board" || rawView === "artifacts" || rawView === "simulator")
			? "files"
			: rawView;
	const liveShareSnap = isLiveShare && tab.liveShareId ? store.liveShareSnapshotOf(tab.liveShareId) : undefined;
	const canvasCount = isLiveShare ? (liveShareSnap?.canvas?.items.length ?? 0) : tab.canvas.items.length;
	const artifacts = isPeer ? [] : store.artifactsOf(tab);
	const artifactsCount = artifacts.length;
	const artifactsBytes = useMemo(() => artifacts.reduce((sum, a) => sum + a.bytes, 0), [artifacts]);
	const setView = (v: CodeView) => store.setCodeView(v);
	const activeTab = codeTabOf(view);
	const sheetStrip = useFileTabStrip(activeTab, true);
	const openFile = store.codeFile(tab.key);
	const setFile = (file?: string) => (store.setCodeFile(tab.key, file), redraw((n) => n + 1));
	// The tasks of its boards that are not settled yet: what the tab's number says.
	const liveShareBoards = canLiveShareBoard && tab.liveShareId ? store.liveShareBoardsOf(tab.liveShareId) : [];
	const liveUnsettled = liveShareBoards.reduce((n, b) => n + b.counts.open + b.counts.taken + b.counts.blocked, 0);
	const unsettled = tab.boards.reduce((n, b) => n + b.counts.open + b.counts.taken + b.counts.blocked, 0);
	useEffect(() => {
		if (!canLiveShareBoard || !tab.liveShareId) return;
		if (!store.hasLiveShareBoards(tab.liveShareId)) {
			void store.refreshLiveShareBoards(tab.liveShareId);
		}
	}, [canLiveShareBoard, tab.liveShareId, liveShare?.online]);
	const hasParticipants = hasParticipantsForTab(tab);
	const participantsCount = participantsCountForTab(tab);
	// In a window narrower than that there is no room beside the conversation: the panel is a stock sheet over it,
	// from the right, and putting it away is closing the panel. The owner's choice (open or not) is the same either way.
	const sheet = !useMediaQuery(ROOM);
	const remoteHost = store.remote ?? (isPeer ? tab.peerName : undefined);

	const available = useMemo<CodeTabName[]>(() => {
		if (isLiveShare) {
			const list: CodeTabName[] = ["participants"];
			if (artifactsCount > 0 || activeTab === "files") list.push("files");
			list.push("canvas", "design");
			if (canLiveShareBoard) list.push("board");
			return list;
		}
		const list: CodeTabName[] = ["changes", "files"];
		if (!remoteHost) list.push("terminal");
		list.push("browser");
		if (!isPeer && (tab.simulatorActive || activeTab === "simulator")) list.push("simulator");
		if (!isPeer) list.push("design", "canvas");
		list.push("agent");
		// The agent's, whichever of its conversations is in front.
		if (!isPeer) list.push("pinned");
		if (!isPeer && (hasParticipants || activeTab === "participants")) list.push("participants");
		if (!isPeer && (tab.programs.length > 0 || activeTab === "running")) list.push("running");
		if (!isPeer && (tab.boards.length > 0 || activeTab === "board")) list.push("board");
		return list;
	}, [isLiveShare, isPeer, remoteHost, artifactsCount, canLiveShareBoard, hasParticipants, tab.simulatorActive, tab.programs.length, tab.boards.length, activeTab]);

	const meta: CodeTabMeta = {
		tab,
		isLiveShare,
		isPeer,
		browserAudio,
		counts: {
			participants: participantsCount || undefined,
			files: isLiveShare ? artifactsCount || undefined : undefined,
			design: !isLiveShare && !isPeer ? tab.design.pins.length || undefined : undefined,
			pinned: !isLiveShare && !isPeer ? store.pinsOf(tab.agent).length || undefined : undefined,
			canvas: canvasCount || undefined,
			running: tab.programs.length || undefined,
			board: (isLiveShare ? liveUnsettled : unsettled) || undefined,
		},
		explicitCount: !isLiveShare && !isPeer ? { running: tab.programs.length, board: unsettled } : {},
	};

	const onSplit = useCallback(
		(item: CodeTabName, groupId: string, edge: dock.Edge) => {
			store.splitCodeGroup(item, groupId, edge, available);
		},
		[available],
	);

	const onDropTab = useCallback(
		(item: CodeTabName, to: { group: string; edge?: dock.Edge; outer?: boolean }) => {
			setDragging(undefined);
			if (to.edge && to.outer) store.splitCodeOuter(item, to.edge);
			else if (to.edge) store.splitCodeGroup(item, to.group, to.edge, available);
			else store.putCodeTab(item, to.group);
		},
		[available],
	);

	if (sheet) {
		const availableSet = new Set(available);
		if (availableSet.has(activeTab)) mountedToolsRef.current.add(activeTab);
		for (const item of mountedToolsRef.current) {
			if (!availableSet.has(item)) mountedToolsRef.current.delete(item);
		}
		const sheetItems = [...mountedToolsRef.current].sort((a, b) => a.localeCompare(b));
		return (
			<SideSheet
				slot="code-panel"
				title="Code panel"
				sheet
				onClose={() => (store.designFullscreen ? store.setDesignFullscreen(false) : store.close("code"))}
				bar={
					<>
						<ScrollArea className="flex min-w-0 flex-initial flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x">
							<ScrollContent className="min-w-fit pb-1.5">
								<Tabs value={activeTab} onValueChange={(v) => v && setView(store.codeViewForTab(v as CodeTabName))}>
									<TabsList ref={sheetStrip} variant="line" activateOnFocus>
										{available.map((item, i) => (
											<CodeTabItem
												key={item}
												item={item}
												row={available}
												index={i}
												groupCount={1}
												meta={meta}
												draggable={false}
											/>
										))}
									</TabsList>
								</Tabs>
							</ScrollContent>
						</ScrollArea>
						<span className="min-w-0 flex-1" />
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => store.close("code")} aria-label="Close the panel"><XIcon /></Button>} />
							<TooltipContent>Close the panel</TooltipContent>
						</HoverTooltip>
					</>
				}
			>
				{sheetItems.map((item) => {
					const isVisible = item === activeTab;
					return (
						<div
							key={item}
							data-view={item}
							aria-hidden={!isVisible || undefined}
							inert={!isVisible ? true : undefined}
							className={isVisible ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "hidden"}
						>
							<CodeToolBody
								item={item}
								tab={tab}
								active={active && isVisible}
								isLiveShare={isLiveShare}
								isPeer={isPeer}
								remoteHost={remoteHost}
								artifacts={artifacts}
								artifactsCount={artifactsCount}
								artifactsBytes={artifactsBytes}
								openFile={openFile}
								setFile={setFile}
								setView={setView}
							/>
						</div>
					);
				})}
			</SideSheet>
		);
	}

	const resolved = resolveCodeDock(store.codeDock, available, activeTab);
	const groups = dock.groupsOf(resolved);
	const isSplit = groups.length > 1;
	const loneGroup = groups.length === 1;
	const barH = codeBarHeight();
	const area: dock.Rect | undefined = room ? { x: 0, y: 0, width: room.width, height: room.height } : undefined;
	const at = area ? dock.layout(resolved, area, CODE_GAP, CODE_MIN) : undefined;
	const focusedGroupId = (store.codeFocus && groups.some((g) => g.id === store.codeFocus) ? store.codeFocus : undefined) ?? dock.groupHolding(resolved, activeTab)?.id ?? groups[0]?.id;
	const byId = [...groups].sort((a, b) => a.id.localeCompare(b.id));
	// Keep every visited tool mounted (hidden when not front of any split group) and sorted/keyed by tool name
	// so switching Code tabs or splitting/moving never remounts Browser, Design, Canvas, Terminal, or Editor.
	const visibleByItem = new Map<CodeTabName, { g: dock.Group; rect: dock.Rect | undefined }>();
	for (const g of groups) {
		const item = g.front as CodeTabName | undefined;
		if (!item) continue;
		const r = at?.groups.get(g.id);
		const rect = r ? { x: r.x, y: r.y + barH, width: r.width, height: Math.max(0, r.height - barH) } : undefined;
		visibleByItem.set(item, { g, rect });
		mountedToolsRef.current.add(item);
	}
	const availableSet = new Set(available);
	for (const item of mountedToolsRef.current) {
		if (!availableSet.has(item)) mountedToolsRef.current.delete(item);
	}
	const renderedItems = [...mountedToolsRef.current].sort((a, b) => a.localeCompare(b));

	return (
		<div
			data-slot="code-panel"
			className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background text-sm"
		>
			<div
				ref={measure}
				data-slot="code-dock"
				data-split={isSplit || undefined}
				data-dropping={Boolean(dragging) || undefined}
				className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
			>
				{byId.map((g) => {
					const r = at?.groups.get(g.id);
					if (!loneGroup && !r) return null;
					const barStyle = loneGroup ? { left: 0, right: 0, top: 0, height: barH } : { left: r!.x, top: r!.y, width: r!.width, height: barH };
					const items = g.items as CodeTabName[];
					const front = (g.front as CodeTabName) ?? items[0];
					if (!front) return null;
					return (
						<div key={g.id} className="absolute flex flex-col" style={barStyle}>
							<CodeGroupBar
								groupId={g.id}
								items={items}
								front={front}
								groupCount={groups.length}
								focused={focusedGroupId === g.id}
								dragging={Boolean(dragging)}
								meta={meta}
								onDragStart={(item) => setDragging(item)}
								onDragEnd={() => setDragging(undefined)}
								onSplit={onSplit}
							/>
						</div>
					);
				})}
				{renderedItems.map((item) => {
					const vis = visibleByItem.get(item);
					const isVisible = Boolean(vis && (loneGroup || vis.rect));
					const bodyStyle = vis
						? loneGroup
							? { left: 0, right: 0, top: barH, bottom: 0 }
							: vis.rect
								? { left: vis.rect.x, top: vis.rect.y, width: vis.rect.width, height: vis.rect.height }
								: undefined
						: undefined;
					return (
						<div
							key={item}
							data-slot="code-group-body"
							data-group={isVisible ? vis!.g.id : undefined}
							data-view={item}
							data-focus={(isVisible && focusedGroupId === vis!.g.id) || undefined}
							aria-hidden={!isVisible || undefined}
							inert={!isVisible ? true : undefined}
							className={cn("absolute flex flex-col overflow-hidden bg-background", !isVisible && "hidden")}
							style={isVisible ? bodyStyle : undefined}
							onPointerDownCapture={vis ? () => {
								if (store.codeFocus !== vis.g.id || codeTabOf(store.codeView) !== item) {
									store.focusCodeGroup(vis.g.id, item);
								}
							} : undefined}
						>
							<CodeToolBody
								item={item}
								tab={tab}
								active={active && isVisible}
								isLiveShare={isLiveShare}
								isPeer={isPeer}
								remoteHost={remoteHost}
								artifacts={artifacts}
								artifactsCount={artifactsCount}
								artifactsBytes={artifactsBytes}
								openFile={openFile}
								setFile={setFile}
								setView={setView}
							/>
						</div>
					);
				})}
				{at && isSplit
					? at.handles.map((h) => {
						const splitNode = dock.findNode(resolved, h.split);
						const childIds = splitNode?.kind === "split" ? splitNode.children.map((c) => c.id) : [];
						return <CodeEdge key={`${h.split}:${h.index}`} h={h} childIds={childIds} />;
					})
					: null}
				{dragging && at && area
					? byId.map((g) => {
						const r = at.groups.get(g.id);
						const sides = at.sides.get(g.id);
						if (!r || !sides) return null;
						const bodyRect: dock.Rect = { x: r.x, y: r.y + barH, width: r.width, height: Math.max(0, r.height - barH) };
						return (
							<CodeDropZones
								key={g.id}
								group={g.id}
								rect={bodyRect}
								sides={sides}
								area={area}
								outerSplit={isSplit}
								soleItem={g.items.length === 1 && g.items[0] === dragging}
								draggedItem={dragging}
								onDropTab={onDropTab}
							/>
						);
					})
					: null}
			</div>
		</div>
	);
}
