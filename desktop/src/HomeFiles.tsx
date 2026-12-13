// The Files tab: pine's home as a folder tree on the left and the file chosen in it on the right (`GET /home/tree`,
// `/home/file`), in the view a conversation's files have. What is the owner's to change by hand is saved
// (`POST /home/write`); pine's configuration and what pine keeps itself are shown and not changed. A file that holds a secret (`homeSecret` in
// src/workspace-view.ts: `.env`, sign-ins, keys) is listed with a lock and its text never reaches the page.
import { FileIcon, FolderIcon, LockIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Layout, PanelImperativeHandle } from "react-resizable-panels";
import { Tree, TreeGroup, TreeItem, TreeItemLabel } from "@ui-sdk/react/tree";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sidebar as SidebarRoot, SidebarContent, SidebarHeader, SidebarProvider } from "@/components/ui/sidebar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FileIcon as FileKind } from "@/components/file-icon";
import { cn } from "@/lib/utils";
import { api, media } from "./api.ts";
import { bridge } from "./bridge.ts";
import { DirRow, type FileSource, FileView, indentOf, SUB } from "./CodePanel.tsx";
import { mimeFromFileName } from "../electron/share.ts";
import { downloadFromView } from "./FileActions.tsx";
import { runShare } from "./share.ts";
import { rowClass, TREE_ITEM } from "./lists.tsx";
import { store, useModel } from "./model.ts";
import { tilde } from "./text.ts";
import { useLoad } from "./use-load.ts";

type HomeEntry = { name: string; dir: boolean; size: number; secret?: true };

/** What the tree has read and shows: kept while the window is open, so that closing the tab and opening it again finds it as it was. */
const home = { open: new Set<string>(), dirs: new Map<string, HomeEntry[]>(), failed: new Map<string, string>(), edits: new Map<string, { draft?: string; base?: string }>() };

/** How wide the tree is, in pixels: where it starts, the least and the most it is dragged to, and where a browser keeps it. */
const TREE_WIDTH = 288;
const TREE_MIN = 180;
const TREE_MAX = 640;
const TREE_KEY = "pine.files.width";

/** A folder's rows, read when it opens; `onLoad` redraws the tree around once they are read. */
function HomeDir({ dir, depth, tick, onLoad }: { dir: string; depth: number; tick: number; onLoad: () => void }) {
	const read = useLoad(() => api.homeTree(dir), [dir, tick]);
	useEffect(() => {
		if (read.loading) return;
		if (read.data) home.dirs.set(dir, read.data.entries), home.failed.delete(dir);
		else home.failed.set(dir, read.error ?? ""), home.dirs.delete(dir);
		onLoad();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [read.loading, read.data, read.error]);
	const failed = home.failed.get(dir);
	if (failed !== undefined) return dir ? <p className="py-2.5 pr-3 text-sm wrap-anywhere text-muted-foreground select-text" style={indentOf(depth)}>{failed}</p> : null;
	const entries = home.dirs.get(dir);
	if (!entries) return <>{Array.from({ length: dir ? 2 : 8 }, (_, i) => <DirRow key={i} depth={depth} skeleton />)}</>;
	return (
		<>
			{entries.map((e) => {
				const full = dir ? `${dir}/${e.name}` : e.name;
				const open = home.open.has(full);
				return (
					<TreeItem key={full} value={full} label={e.name} branch={e.dir} className={TREE_ITEM} data-path={full} data-secret={e.secret || undefined}>
						{e.secret && !e.dir ? (
							// A file that holds a secret: its name and a lock where its size would be.
							<TreeItemLabel className={rowClass(store.codeFile("home") === full)} style={indentOf(depth)} title={full}>
								<span className="w-3.5 flex-none" />
								<FileKind name={e.name} />
								<span className="min-w-0 flex-1 truncate text-muted-foreground">{e.name}</span>
								<LockIcon className="size-3.5 shrink-0 text-faint" aria-label="Holds secrets" />
							</TreeItemLabel>
						) : (
							<DirRow name={e.name} path={full} dir={e.dir} size={e.size} depth={depth} open={open} active={store.codeFile("home") === full} />
						)}
						{e.dir ? <TreeGroup>{open ? <HomeDir dir={full} depth={depth + 1} tick={tick} onLoad={onLoad} /> : null}</TreeGroup> : null}
					</TreeItem>
				);
			})}
		</>
	);
}

/**
 * pine's home, to look through: the tree in a stock side bar beside the file chosen in it, as the Manual lays out
 * its chapters. Where the tab is narrow it shows one of the two, the file with a way back to the tree.
 */
export function HomeFiles() {
	const s = useModel(store);
	const [, redrawn] = useState(0);
	const redraw = () => redrawn((n) => n + 1);
	const [tick, setTick] = useState(0);
	const root = s.service.status === "ready" ? s.service.home : undefined;
	const pick = (next?: string) => (store.setCodeFile("home", next), redraw());
	const isDir = (full: string) => {
		const at = full.lastIndexOf("/");
		return Boolean(home.dirs.get(at > 0 ? full.slice(0, at) : "")?.find((e) => e.name === full.slice(at + 1))?.dir);
	};
	const toggle = (full: string) => (home.open.has(full) ? home.open.delete(full) : home.open.add(full), redraw());
	const entries = home.dirs.get("");
	const failed = home.failed.get("");
	const file = store.codeFile("home");
	// Whether the tab has room for the tree beside the file (42rem, Tailwind's `@2xl`): narrower, it shows one of the two.
	const frame = useRef<HTMLDivElement>(null);
	const [wide, setWide] = useState(true);
	useLayoutEffect(() => {
		const el = frame.current;
		if (!el) return;
		const measure = () => setWide(el.clientWidth >= 42 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
		measure();
		const seen = new ResizeObserver(measure);
		seen.observe(el);
		return () => seen.disconnect();
	}, []);
	const panel = useRef<PanelImperativeHandle>(null);
	const keep = (px: number) => (store.setPanelWidth("files", px), typeof bridge.windowLayout !== "function" && localStorage.setItem(TREE_KEY, String(px)));
	// The layout is told in shares of the room the two panels have together: kept in pixels, as the side bar's width is.
	const kept = (layout: Layout) => {
		const share = layout["files-tree"];
		const room = frame.current?.clientWidth;
		if (share !== undefined && room) keep(Math.round((share * room) / 100));
	};
	const tree = (
		<SidebarRoot collapsible="none" className="w-full min-w-0 bg-transparent">
			<SidebarHeader className={cn(SUB, "flex-row")}>
				<FolderIcon className="shrink-0" />
				<span className="min-w-0 flex-1 truncate font-mono" title={root}>{root ? tilde(root) : "pine's home"}</span>
				<HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="reload" aria-label="Read the folders again" onClick={() => (home.dirs.clear(), home.failed.clear(), setTick((n) => n + 1))}><RotateCwIcon /></Button>} /><TooltipContent>Read the folders again</TooltipContent></HoverTooltip>
			</SidebarHeader>
			<SidebarContent>
				<ScrollArea className="flex min-h-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
					<div className="flex flex-col py-1">
						{failed ? <Empty><EmptyHeader><EmptyMedia variant="icon"><FolderIcon /></EmptyMedia><EmptyTitle>Could not read pine's home</EmptyTitle><EmptyDescription>{failed}</EmptyDescription></EmptyHeader></Empty> : null}
						{entries && !entries.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><FolderIcon /></EmptyMedia><EmptyTitle>pine's home is empty</EmptyTitle></EmptyHeader></Empty> : null}
						<Tree
							aria-label="Files in pine's home"
							className="outline-none"
							value={file ?? null}
							onValueChange={(v: unknown) => {
								const at = Array.isArray(v) ? v[0] : v;
								if (typeof at === "string" && !isDir(at)) pick(at);
							}}
							expanded={[...home.open]}
							onExpandedChange={(open) => ((home.open = new Set(open)), redraw())}
							expandOnPress={false}
							onAction={(full) => (isDir(full) ? toggle(full) : pick(full))}
						>
							<HomeDir dir="" depth={0} tick={tick} onLoad={redraw} />
						</Tree>
					</div>
				</ScrollArea>
			</SidebarContent>
		</SidebarRoot>
	);
	// The file is the view a conversation's files have: read, changed and saved the same way. pine says which files are yours to change here.
	const source: FileSource = {
		edits: home.edits,
		read: api.homeFile,
		write: api.homeWrite,
		media: media.home,
		root,
		download: (f) => downloadFromView("/home/download", { path: f }, f.slice(f.lastIndexOf("/") + 1)),
		share: async (f, anchor) => {
			if (store.local && !store.remote && root && store.platform === "darwin") {
				await runShare({ filePaths: [`${root}/${f}`], ...(anchor ? { anchor } : {}) });
				return;
			}
			const name = f.slice(f.lastIndexOf("/") + 1);
			await runShare({
				title: name,
				download: { url: "/home/download", body: { path: f }, name, mime: mimeFromFileName(name) },
				...(anchor ? { anchor } : {}),
			});
		},
		tick,
		saved: () => store.diskChanged(),
		fill: true,
	};
	const shown = file ? (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="home-file" data-path={file}>
			<FileView key={file} source={source} at="home" file={file} close={wide ? undefined : () => pick(undefined)} />
		</div>
	) : null;
	const treeWidth = Math.min(TREE_MAX, Math.max(TREE_MIN, store.widthOf("files") ?? (Number(localStorage.getItem(TREE_KEY)) || TREE_WIDTH)));
	return (
		<div ref={frame} data-slot="home-files" className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border bg-background text-sm">
			<SidebarProvider open className="min-h-0 w-full min-w-0 flex-1">
				{/* One stable panel group across the `42rem` breakpoint so crossing it keeps the open `<FileView>` (or `<Tree>`) mounted in place. */}
				<ResizablePanelGroup orientation="horizontal" onLayoutChanged={(layout, meta) => wide && meta.isUserInteraction && kept(layout)}>
					{wide || !shown ? (
						<ResizablePanel id="files-tree" className="flex" panelRef={panel} defaultSize={wide ? treeWidth : undefined} minSize={wide ? TREE_MIN : undefined} maxSize={wide ? TREE_MAX : undefined} groupResizeBehavior="preserve-pixel-size">
							{tree}
						</ResizablePanel>
					) : null}
					{wide ? <ResizableHandle data-slot="files-edge" disableDoubleClick onDoubleClick={() => (panel.current?.resize(TREE_WIDTH), keep(TREE_WIDTH))} title="Drag to resize the list of files" /> : null}
					{wide || shown ? (
						<ResizablePanel id="files-file" className="flex min-w-0" minSize={wide ? 240 : undefined}>
							{shown ?? (
								<Empty>
									<EmptyHeader>
										<EmptyMedia variant="icon"><FileIcon /></EmptyMedia>
										<EmptyTitle>Pick a file</EmptyTitle>
										<EmptyDescription>pine's home holds its settings, your agents and their workspaces, themes, views and skills. What is yours to change by hand you change here; pine's settings you change in Settings.</EmptyDescription>
									</EmptyHeader>
								</Empty>
							)}
						</ResizablePanel>
					) : null}
				</ResizablePanelGroup>
			</SidebarProvider>
		</div>
	);
}
