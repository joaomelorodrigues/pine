// Pine's Trash in Settings > Storage: inspect files and folders tidied out of agents' workspaces
// (~/.pine/trash/<agent>/...), put any item back into its workspace, delete one permanently, or
// empty all trash at once. Files are read through the control API's home viewer (always read-only).
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, FolderIcon, LockIcon, MessageSquareIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FileIcon as FileKind } from "@/components/file-icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { useEffect, useMemo, useState } from "react";
import { api, media, type TrashEntry, type TrashList } from "./api.ts";
import { bridge } from "./bridge.ts";
import { FileView, type FileSource } from "./CodePanel.tsx";
import { downloadFromView } from "./FileActions.tsx";
import { sizeText } from "./cleanup-fields.ts";
import { store } from "./model.ts";
import { Failed, Section } from "./settings-parts.tsx";
import { ago, baseName, plural, tilde } from "./text.ts";
import { useLoad } from "./use-load.ts";
import { agentName } from "./agent-names.ts";

function expiryText(expires?: number): string {
	if (expires === undefined) return "deletes at next tidy";
	const left = expires - Date.now();
	if (left <= 0) return "deletes at next tidy";
	const days = Math.ceil(left / 86_400_000);
	return days <= 1 ? "deletes within 1 day" : `deletes in ${days} days`;
}

/** Browses a trashed folder inside pine's home, letting the owner open any file inside in `FileView`. */
function TrashedFolderView({ rootPath, source }: { rootPath: string; source: FileSource }) {
	const [dir, setDir] = useState(rootPath);
	const [file, setFile] = useState<string>();
	useEffect(() => {
		setDir(rootPath);
		setFile(undefined);
	}, [rootPath]);
	const listing = useLoad(() => api.homeTree(dir), [dir, source.tick]);
	if (file) {
		return <FileView key={file} source={source} at="trash" file={file} close={() => setFile(undefined)} />;
	}
	const rel = dir === rootPath ? "" : dir.slice(rootPath.length + 1);
	const goUp = () => {
		if (dir === rootPath) return;
		const i = dir.lastIndexOf("/");
		setDir(i > rootPath.length ? dir.slice(0, i) : rootPath);
	};
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-slot="trash-folder-view">
			{rel ? (
				<div className="flex items-center gap-1.5 border-b px-2.5 py-1.5 text-xs text-muted-foreground">
					<Button variant="ghost" size="icon-xs" onClick={goUp} aria-label="Up one folder">
						<ChevronLeftIcon />
					</Button>
					<span className="truncate font-mono">{rel}/</span>
				</div>
			) : null}
			<ScrollArea className="min-h-0 flex-1">
				{listing.error ? (
					<Empty className="py-10">
						<EmptyHeader>
							<EmptyMedia variant="icon"><FolderIcon /></EmptyMedia>
							<EmptyTitle>Could not open folder</EmptyTitle>
							<EmptyDescription>{listing.error}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : !listing.data ? (
					<div className="flex flex-col gap-2 p-3">
						<Skeleton className="h-6 w-2/3" />
						<Skeleton className="h-6 w-1/2" />
						<Skeleton className="h-6 w-3/5" />
					</div>
				) : listing.data.entries.length === 0 ? (
					<Empty className="py-10">
						<EmptyHeader>
							<EmptyMedia variant="icon"><FolderIcon /></EmptyMedia>
							<EmptyTitle>Empty folder</EmptyTitle>
						</EmptyHeader>
					</Empty>
				) : (
					<div className="flex flex-col divide-y divide-border/50">
						{listing.data.entries.map((entry) => {
							const full = `${dir}/${entry.name}`;
							return (
								<button
									key={entry.name}
									type="button"
									onClick={() => (entry.dir ? setDir(full) : setFile(full))}
									data-action-row=""
									className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors"
								>
									<FileKind name={entry.name} dir={entry.dir} />
									<span className="min-w-0 flex-1 truncate font-mono">{entry.name}{entry.dir ? "/" : ""}</span>
									{entry.secret ? <LockIcon className="size-3.5 shrink-0 text-muted-foreground" /> : null}
									{!entry.dir ? <span className="shrink-0 tabular-nums text-muted-foreground">{sizeText(entry.size)}</span> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
								</button>
							);
						})}
						{listing.data.more ? <p className="px-3 py-2 text-xs text-muted-foreground">Showing the first entries of a large folder.</p> : null}
					</div>
				)}
			</ScrollArea>
		</div>
	);
}

export function TrashSection({ data, error, onChanged }: { data?: TrashList; error?: string; onChanged: () => void }) {
	const [filter, setFilter] = useState<string>("all");
	const [selectedKey, setSelectedKey] = useState<string>();
	const [acting, setActing] = useState(false);
	const [deleting, setDeleting] = useState<TrashEntry>();
	const [emptying, setEmptying] = useState(false);
	const [tick, setTick] = useState(0);

	const items = data?.items ?? [];
	const agents = useMemo(() => {
		const counts = new Map<string, number>();
		for (const item of items) counts.set(item.agent, (counts.get(item.agent) ?? 0) + 1);
		return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	}, [items]);

	const activeFilter = filter !== "all" && !agents.some(([id]) => id === filter) ? "all" : filter;
	const visible = useMemo(
		() => (activeFilter === "all" ? items : items.filter((i) => i.agent === activeFilter)),
		[items, activeFilter],
	);

	const itemKey = (i: TrashEntry) => `${i.agent}\0${i.path}`;
	const selected = visible.find((i) => itemKey(i) === selectedKey) ?? visible[0];

	const edits = useMemo(() => new Map<string, { draft?: string; base?: string }>(), []);
	const homeRoot = data?.root ? data.root.replace(/[/\\][^/\\]+$/, "") : undefined;
	const source: FileSource = useMemo(
		() => ({
			edits,
			read: api.homeFile,
			readBytes: api.homeFileBytes,
			write: async () => {
				throw new Error("Trash files are read-only.");
			},
			media: media.home,
			root: homeRoot,
			download: (f) => downloadFromView("/home/download", { path: f }, f.slice(f.lastIndexOf("/") + 1)),
			tick,
			saved: () => {},
			fill: true,
		}),
		[edits, homeRoot, tick],
	);

	const restore = async (item: TrashEntry) => {
		setActing(true);
		const done = await store.attempt(() => api.restoreTrash(item.agent, item.path));
		setActing(false);
		if (!done) return;
		if (done.kind === "session") {
			store.flash(`Restored session ${done.restored} for ${agentName(item.agent)}.`, "good", 4000);
			void store.openTab(item.agent, done.restored);
		} else {
			store.flash(`Put ${done.restored} back into ${agentName(item.agent)}'s workspace.`, "good", 4000);
		}
		setTick((n) => n + 1);
		onChanged();
	};

	const removeOne = async (item: TrashEntry) => {
		setActing(true);
		const done = await store.attempt(() => api.deleteTrash(item.agent, item.path));
		setActing(false);
		if (!done) return;
		store.flash(`Deleted ${item.original} permanently (${sizeText(done.freed)}).`, "good", 3500);
		setTick((n) => n + 1);
		onChanged();
	};

	const emptyAll = async () => {
		setActing(true);
		const targetAgent = activeFilter === "all" ? undefined : activeFilter;
		const done = await store.attempt(() => api.emptyTrash(targetAgent));
		setActing(false);
		if (!done) return;
		store.flash(
			targetAgent
				? `Deleted ${done.removed} trashed ${done.removed === 1 ? "item" : "items"} for ${agentName(targetAgent)} (${sizeText(done.freed)}).`
				: `Deleted all ${done.removed} trashed ${done.removed === 1 ? "item" : "items"} (${sizeText(done.freed)}).`,
			"good",
			4000,
		);
		setTick((n) => n + 1);
		onChanged();
	};

	const about = data
		? items.length > 0
			? `${items.length} ${items.length === 1 ? "item" : "items"} (${sizeText(data.total)}) in ${tilde(data.root)}. Inspect any item, put it back, or delete it permanently.`
			: `Tidied workspace files and ephemeral sessions wait in ${tilde(data.root)}/<agent> before they are deleted permanently.`
		: "Tidied workspace files and ephemeral sessions wait here before they are deleted permanently.";

	const emptyLabel = activeFilter === "all" ? "Delete all…" : `Delete all for ${activeFilter}…`;

	return (
		<Section
			title="Trash"
			data-find="storage-trash"
			about={about}
			actions={
				items.length > 0 ? (
					<>
						{!store.remote && data?.root ? (
							<Button variant="outline" size="sm" onClick={() => void bridge.reveal(data.root)}>
								<ExternalLinkIcon data-icon="inline-start" />
								Open folder
							</Button>
						) : null}
						<Button variant="destructive" size="sm" data-action="trash-empty" className="h-auto min-h-7 max-w-full whitespace-normal wrap-anywhere" disabled={acting} onClick={() => setEmptying(true)}>
							<Trash2Icon data-icon="inline-start" />
							{emptyLabel}
						</Button>
					</>
				) : undefined
			}
		>
			{error ? (
				<Failed error={error} />
			) : !data ? (
				<div className="flex flex-col gap-2">
					<Skeleton className="h-12 w-full rounded-lg" />
					<Skeleton className="h-12 w-full rounded-lg" />
				</div>
			) : items.length === 0 ? (
				<Empty data-slot="storage-trash-empty" className="py-8">
					<EmptyHeader>
						<EmptyMedia variant="icon"><Trash2Icon /></EmptyMedia>
						<EmptyTitle>Trash is empty</EmptyTitle>
						<EmptyDescription>Tidied workspace files and ephemeral sessions wait here until their retention window expires.</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<div className="@container/trash flex flex-col gap-2.5">
					{agents.length > 1 ? (
						<div className="flex flex-wrap items-center gap-1" data-slot="storage-trash-filter">
							<Button variant="ghost" aria-pressed={activeFilter === "all"} size="xs" onClick={() => setFilter("all")}>
								All ({items.length})
							</Button>
							{agents.map(([id, count]) => (
								<Button key={id} variant="ghost" aria-pressed={activeFilter === id} size="xs" className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere" onClick={() => setFilter(id)}>
									{id} ({count})
								</Button>
							))}
						</div>
					) : null}
					<div data-slot="storage-trash-browser" className="flex h-[460px] flex-col overflow-hidden rounded-lg border bg-background @2xl/trash:flex-row">
						<div className="flex max-h-48 w-full shrink-0 flex-col border-b @2xl/trash:max-h-none @2xl/trash:w-64 @2xl/trash:border-r @2xl/trash:border-b-0">
							<ScrollArea className="h-full">
								<div className="flex flex-col divide-y divide-border/50">
									{visible.map((item) => {
										const k = itemKey(item);
										const isSelected = selected ? itemKey(selected) === k : false;
										return (
											<button
												key={k}
												type="button"
												data-trash-item={`${item.agent}/${item.path}`}
												data-action-row=""
												aria-current={isSelected ? "true" : undefined}
												onClick={() => setSelectedKey(k)}
												className={cn(
													"flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors",
													isSelected && "bg-active-fill [--action-hover:var(--active-fill)]",
												)}
											>
												<span className="mt-0.5 shrink-0">
													{item.kind === "session" ? <MessageSquareIcon aria-hidden className="size-4 shrink-0 text-faint" /> : <FileKind name={baseName(item.path)} dir={item.folder} />}
												</span>
												<span className="flex min-w-0 flex-1 flex-col gap-0.5">
													<span className="truncate text-xs font-medium">{item.kind === "session" ? item.original : item.path}</span>
													{item.label ? <span className="truncate text-[11px] text-muted-foreground">{item.label}</span> : null}
													<span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
														<Badge variant="secondary" className="h-4 px-1.5 text-[10px]">{agentName(item.agent)}</Badge>
														{item.kind === "session" ? <Badge variant="outline" className="h-4 px-1.5 text-[10px]">Session</Badge> : null}
														<span className="tabular-nums">{sizeText(item.bytes)}</span>
														{item.folder && item.kind !== "session" ? <span>· {item.files} {item.files === 1 ? "file" : "files"}</span> : null}
													</span>
													<span className="truncate text-[11px] text-muted-foreground">
														{ago(item.at)} · {expiryText(item.expires)}
													</span>
												</span>
											</button>
										);
									})}
								</div>
							</ScrollArea>
						</div>
						<div className="flex min-h-0 min-w-0 flex-1 flex-col">
							{selected ? (
								<>
									<div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
										<div className="flex min-w-0 flex-col">
											<span className="truncate font-mono text-xs font-medium" title={`${selected.agent}/${selected.original}`}>
												{selected.agent}/{selected.original}
											</span>
											<span className="text-[11px] text-muted-foreground">
												{sizeText(selected.bytes)} · trashed {ago(selected.at)} · {expiryText(selected.expires)}
											</span>
										</div>
										<div className="flex shrink-0 items-center gap-1.5">
											<Button variant="outline" size="xs" data-action="trash-restore" disabled={acting} onClick={() => void restore(selected)}>
												<Undo2Icon data-icon="inline-start" />
												Put back
											</Button>
											<Button variant="destructive" size="xs" data-action="trash-delete" disabled={acting} onClick={() => setDeleting(selected)}>
												<Trash2Icon data-icon="inline-start" />
												Delete…
											</Button>
										</div>
									</div>
									<div className="flex min-h-0 min-w-0 flex-1 flex-col">
										{selected.kind === "session" ? (
											<FileView key={`${selected.homePath}/session.md`} source={source} at="trash" file={`${selected.homePath}/session.md`} />
										) : selected.folder ? (
											<TrashedFolderView key={selected.homePath} rootPath={selected.homePath} source={source} />
										) : (
											<FileView key={selected.homePath} source={source} at="trash" file={selected.homePath} />
										)}
									</div>
								</>
							) : null}
						</div>
					</div>
				</div>
			)}

			<ConfirmDialog
				open={Boolean(deleting)}
				onOpenChange={(now) => now || setDeleting(undefined)}
				title={`Delete ${deleting?.original} permanently?`}
				description={`This permanently removes it from pine's trash for ${deleting?.agent}. It can't be undone.`}
				confirmLabel="Delete"
				onConfirm={() => deleting && removeOne(deleting)}
			/>

			<ConfirmDialog
				open={emptying}
				onOpenChange={setEmptying}
				title={activeFilter === "all" ? "Delete everything in pine's trash?" : `Delete all trashed files for ${activeFilter}?`}
				description={
					activeFilter === "all"
						? `This permanently deletes ${plural(items.length, "item")} (${sizeText(data?.total ?? 0)}) across ${plural(agents.length, "agent")}. It can't be undone.`
						: `This permanently deletes ${plural(visible.length, "item")} (${sizeText(visible.reduce((n, i) => n + i.bytes, 0))}) for ${activeFilter}. It can't be undone.`
				}
				confirmLabel="Delete all"
				onConfirm={() => emptyAll()}
			/>
		</Section>
	);
}
