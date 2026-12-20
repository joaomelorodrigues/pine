import {
	BookmarkIcon,
	BotIcon,
	ClockIcon,
	FilterIcon,
	FolderGit2Icon,
	FolderIcon,
	InboxIcon,
	LayersIcon,
	type LucideIcon,
	PinIcon,
	PlusIcon,
	SparklesIcon,
	StarIcon,
	ZapIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { SIDEBAR_FAVORITE_ICONS, type SidebarFavorite, type SidebarFavoriteIcon } from "../../electron/window-layout.ts";
import { LENS_LABEL, projectKey } from "../lenses.ts";
import { store, useModel } from "../model.ts";
import { SECTION_COLORS } from "../section-colors.ts";
import { isHex } from "../theme.ts";
import { tilde } from "../text.ts";

/** Fixed width of the favorites icon rail in CSS pixels (matches `w-[52px]`). */
export const FAVORITES_RAIL_WIDTH = 52;

const VIEW_ICONS: Record<SidebarFavoriteIcon, LucideIcon> = {
	inbox: InboxIcon,
	layers: LayersIcon,
	sparkles: SparklesIcon,
	zap: ZapIcon,
	star: StarIcon,
	clock: ClockIcon,
	folder: FolderIcon,
	filter: FilterIcon,
	bot: BotIcon,
	bookmark: BookmarkIcon,
};

const QUICK_VIEWS: Array<Omit<Extract<SidebarFavorite, { kind: "view" }>, "id">> = [
	{ kind: "view", label: "Unread", icon: "inbox", lens: "all", filters: ["unread"] },
	{ kind: "view", label: "Pinned", icon: "star", lens: "all", filters: ["pinned"] },
	{ kind: "view", label: "Working", icon: "sparkles", lens: "all", filters: ["working"] },
	{ kind: "view", label: "Work", icon: "layers", lens: "work" },
	{ kind: "view", label: "Automations", icon: "zap", lens: "automations" },
];

const FOLDER_FALLBACK_VARS = ["var(--info)", "var(--merged)", "var(--brand)", "var(--plan)", "var(--warn)"] as const;

function fallbackFolderColor(folder: string): string {
	let hash = 0;
	for (let i = 0; i < folder.length; i++) hash = (hash * 31 + folder.charCodeAt(i)) | 0;
	return FOLDER_FALLBACK_VARS[Math.abs(hash) % FOLDER_FALLBACK_VARS.length];
}

/** Monogram folder tile with a subtle top folder ear so folder pins read apart from agent avatars. */
function FolderTile({ code, accent }: { code: string; accent: string }) {
	return (
		<div className="relative flex size-7.5 items-center justify-center">
			<span
				className="absolute top-0 left-0.5 h-1.5 w-3 rounded-t-[3px]"
				style={{ backgroundColor: `color-mix(in srgb, ${accent} 26%, var(--raised))`, opacity: 0.78 }}
			/>
			<div
				className="relative mt-0.5 flex h-6.5 w-7.5 items-center justify-center rounded-[7px] text-[10.5px] font-semibold tracking-tight"
				style={{
					backgroundColor: `color-mix(in srgb, ${accent} 22%, var(--raised))`,
					color: accent,
				}}
			>
				{code}
			</div>
		</div>
	);
}

/**
 * Draft A Favorites Rail (without top speech-bubble anchor):
 * One draggable 52 px vertical icon strip for one-click access to pinned agents, folders,
 * and configurable sidebar views, ending with a `+` popover to pin items or save the active view.
 */
export function FavoritesRail({ mobile, standalone, onActivate }: { mobile?: boolean; standalone?: boolean; onActivate?: () => void }) {
	const s = useModel(store);
	const items = s.resolvedFavorites();
	const activeId = s.activeFavoriteId();
	const [dragId, setDragId] = useState<string>();
	const [dropId, setDropId] = useState<string>();
	const [editing, setEditing] = useState<SidebarFavorite>();

	const onTileContextMenu = async (e: React.MouseEvent, fav: SidebarFavorite, index: number) => {
		e.preventDefault();
		const menu: MenuEntry[] = [];
		if (fav.kind === "agent") {
			menu.push({ id: "new", label: `New conversation with ${fav.agent}` });
			menu.push({ id: "sep-a", label: "", separator: true });
		} else if (fav.kind === "view") {
			menu.push({ id: "edit", label: "Edit label & icon…" });
			menu.push({ id: "update-view", label: "Update to current sidebar view" });
			menu.push({ id: "sep-v", label: "", separator: true });
		} else {
			menu.push({ id: "edit", label: "Edit label & color…" });
			menu.push({ id: "sep-f", label: "", separator: true });
		}
		if (index > 0) menu.push({ id: "up", label: "Move up" });
		if (index < items.length - 1) menu.push({ id: "down", label: "Move down" });
		menu.push({ id: "sep-r", label: "", separator: true });
		menu.push({ id: "remove", label: "Unpin from favorites", danger: true });

		const picked = await contextMenu(menu, { x: e.clientX, y: e.clientY });
		if (!picked) return;
		if (picked === "new" && fav.kind === "agent") {
			void s.openDraft({ agent: fav.agent });
		} else if (picked === "edit") {
			setEditing(fav);
		} else if (picked === "update-view" && fav.kind === "view") {
			const snap = s.currentViewSnapshot();
			s.updateFavorite(fav.id, {
				lens: snap.lens,
				scope: snap.scope.length ? snap.scope : undefined,
				folder: snap.folder,
				group: snap.group,
				filters: snap.filters.length ? snap.filters : undefined,
			});
		} else if (picked === "up") {
			s.moveFavorite(fav.id, -1);
		} else if (picked === "down") {
			s.moveFavorite(fav.id, 1);
		} else if (picked === "remove") {
			s.removeFavorite(fav.id);
		}
	};

	const tooltipOf = (fav: SidebarFavorite): { title: string; detail?: string } => {
		if (fav.kind === "agent") {
			const agent = s.sidebarAgent(fav.agent);
			return { title: fav.label || fav.agent, detail: agent?.description || "Agent" };
		}
		if (fav.kind === "folder") {
			return { title: fav.label || s.projectName(fav.folder), detail: tilde(fav.folder) };
		}
		const parts: string[] = [LENS_LABEL[fav.lens]];
		if (fav.scope?.length) parts.push(fav.scope.join(", "));
		if (fav.folder) parts.push(s.projectName(fav.folder));
		if (fav.filters?.length) parts.push(fav.filters.join(" + "));
		return { title: fav.label, detail: parts.join(" · ") };
	};

	return (
		<aside
			data-slot="favorites-rail"
			aria-label="Favorites rail"
			className={cn(
				"flex w-[52px] flex-none flex-col items-center pb-2 select-none",
				!standalone && "border-r border-line-soft/80",
				mobile ? "bg-muted/60" : "bg-transparent",
			)}
		>
			<ScrollArea className="-mt-1 min-h-0 w-full flex-1 *:data-[slot=scroll-area-scrollbar]:hidden">
				<div className="flex w-full flex-col items-center gap-2 pt-1 pb-1">
					{items.map((fav, index) => {
						const active = activeId === fav.id;
						const { count, working } = s.favoriteBadge(fav);
						const badge = count > 9 ? "9+" : count > 0 ? String(count) : undefined;
						const tip = tooltipOf(fav);
						const agentInfo = fav.kind === "agent" ? (s.sidebarAgent(fav.agent) ?? { id: fav.agent }) : undefined;
						const folderColor =
							fav.kind === "folder"
								? (isHex(fav.color) ? fav.color : s.sectionColor(projectKey(fav.folder)) ?? fallbackFolderColor(fav.folder))
								: undefined;
						const ViewIcon = fav.kind === "view" ? VIEW_ICONS[fav.icon ?? "bookmark"] ?? BookmarkIcon : undefined;

						return (
							<div
								key={fav.id}
								data-slot="favorite-tile"
								data-favorite-id={fav.id}
								data-favorite-kind={fav.kind}
								data-active={active || undefined}
								className={cn(
									"relative flex w-full items-center justify-center",
									dropId === fav.id && dragId && dragId !== fav.id && "before:absolute before:-top-1 before:right-2.5 before:left-2.5 before:h-0.5 before:rounded-full before:bg-selection-mark before:content-['']",
								)}
								draggable
								onDragStart={(e) => {
									setDragId(fav.id);
									e.dataTransfer.effectAllowed = "move";
									e.dataTransfer.setData("text/plain", fav.id);
								}}
								onDragOver={(e) => {
									if (!dragId || dragId === fav.id) return;
									e.preventDefault();
									e.dataTransfer.dropEffect = "move";
									if (dropId !== fav.id) setDropId(fav.id);
								}}
								onDragLeave={() => {
									if (dropId === fav.id) setDropId(undefined);
								}}
								onDrop={(e) => {
									e.preventDefault();
									if (dragId && dragId !== fav.id) s.reorderFavorites(dragId, fav.id);
									setDragId(undefined);
									setDropId(undefined);
								}}
								onDragEnd={() => {
									setDragId(undefined);
									setDropId(undefined);
								}}
							>
								{active ? <span className="pointer-events-none absolute left-0 h-5 w-[3px] rounded-r-full bg-selection-mark" /> : null}
								<HoverTooltip>
									<TooltipTrigger
										render={
											<button
												type="button"
												aria-label={tip.title}
												aria-pressed={active}
												className={cn(
													"relative flex size-8 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
													active ? "bg-active-fill text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
													dragId === fav.id && "opacity-50",
												)}
												onClick={() => {
													s.activateFavorite(fav);
													onActivate?.();
												}}
												onContextMenu={(e) => void onTileContextMenu(e, fav, index)}
											/>
										}
									>
										{fav.kind === "agent" && agentInfo ? (
											<AgentAvatar agent={agentInfo} size="default" className="size-8" />
										) : fav.kind === "folder" ? (
											<FolderTile code={(fav.code || s.defaultFolderCode(fav.folder)).toUpperCase()} accent={folderColor!} />
										) : ViewIcon ? (
											<span className={cn("flex size-8 items-center justify-center rounded-lg", active ? "text-foreground" : "bg-secondary/80 text-muted-foreground")}>
												<ViewIcon className="size-4" />
											</span>
										) : null}
										{badge ? (
											<span className="pointer-events-none absolute -top-1 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-selection-mark px-1 text-[9.5px] leading-none font-semibold text-primary-foreground ring-2 ring-muted tabular-nums">
												{badge}
											</span>
										) : null}
										{working && !badge ? (
											<span className="pointer-events-none absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-primary ring-2 ring-muted" />
										) : null}
									</TooltipTrigger>
									<TooltipContent side="right">
										<div className="font-medium">{tip.title}</div>
										{tip.detail ? <div className="text-xs text-muted-foreground">{tip.detail}</div> : null}
									</TooltipContent>
								</HoverTooltip>
							</div>
						);
					})}

					{items.length > 0 ? <Separator className="my-0.5 w-5" /> : null}
					<AddFavoritePopover pinned={items} />
				</div>
			</ScrollArea>

			{editing ? <EditFavoriteDialog favorite={editing} onClose={() => setEditing(undefined)} /> : null}
		</aside>
	);
}

/** Bottom `+` button and popover for pinning an agent, folder, quick preset, or snapshotting the active sidebar view. */
function AddFavoritePopover({ pinned }: { pinned: SidebarFavorite[] }) {
	const s = useModel(store);
	const [open, setOpen] = useState(false);
	const [savingView, setSavingView] = useState(false);
	const [viewName, setViewName] = useState("");
	const [viewIcon, setViewIcon] = useState<SidebarFavoriteIcon>("bookmark");

	const snap = s.currentViewSnapshot();
	const pinnedAgents = new Set(pinned.filter((f): f is Extract<SidebarFavorite, { kind: "agent" }> => f.kind === "agent").map((f) => f.agent));
	const pinnedFolders = new Set(pinned.filter((f): f is Extract<SidebarFavorite, { kind: "folder" }> => f.kind === "folder").map((f) => f.folder));
	const unpinnedAgents = s.agents.filter((a) => !pinnedAgents.has(a.id));
	const unpinnedFolders = s.knownFolders().filter((dir) => !pinnedFolders.has(dir));
	const unpinnedPresets = QUICK_VIEWS.filter(
		(q) =>
			!pinned.some(
				(f) =>
					f.kind === "view" &&
					f.lens === q.lens &&
					(f.filters ?? []).join(",") === (q.filters ?? []).join(",") &&
					!(f.scope?.length) &&
					!f.folder,
			),
	);

	const beginSaveView = () => {
		setViewName(snap.defaultLabel);
		setViewIcon(snap.lens === "work" ? "layers" : snap.lens === "automations" ? "zap" : snap.filters.includes("unread") ? "inbox" : snap.filters.includes("pinned") ? "star" : "bookmark");
		setSavingView(true);
	};

	const commitSaveView = () => {
		const label = viewName.trim() || snap.defaultLabel;
		s.pinFavorite({
			kind: "view",
			label,
			icon: viewIcon,
			lens: snap.lens,
			...(snap.scope.length ? { scope: snap.scope } : {}),
			...(snap.folder ? { folder: snap.folder } : {}),
			...(snap.group?.length ? { group: snap.group } : {}),
			...(snap.filters.length ? { filters: snap.filters } : {}),
		});
		setSavingView(false);
		setOpen(false);
	};

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setSavingView(false);
			}}
		>
			<HoverTooltip disabled={open}>
				<TooltipTrigger
					render={
						<PopoverTrigger
							render={
								<button
									type="button"
									data-slot="favorites-add"
									aria-label="Pin agent, folder, or view"
									className={cn(
										"flex size-7.5 items-center justify-center rounded-full border border-dashed border-border transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
										open ? "bg-active-fill text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
									)}
								/>
							}
						/>
					}
				>
					<PlusIcon className="size-3.5" />
				</TooltipTrigger>
				<TooltipContent side="right">Pin agent, folder, or view</TooltipContent>
			</HoverTooltip>

			<PopoverContent side="right" align="end" sideOffset={8} className="w-64 p-1.5" data-slot="favorites-add-popover">
				{savingView ? (
					<div className="flex flex-col gap-3 p-1.5">
						<div>
							<div className="text-xs font-medium text-foreground">Save current sidebar view</div>
							<div className="truncate text-[11px] text-muted-foreground">{snap.summary}</div>
						</div>
						<FieldGroup className="gap-2.5">
							<Field>
								<FieldLabel htmlFor="fav-view-name" className="text-xs">Name</FieldLabel>
								<Input
									id="fav-view-name"
									autoFocus
									value={viewName}
									onChange={(e) => setViewName(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commitSaveView())}
									placeholder={snap.defaultLabel}
								/>
							</Field>
							<Field>
								<FieldLabel className="text-xs">Icon</FieldLabel>
								<ToggleGroup
									variant="outline"
									size="sm"
									className="flex-wrap"
									value={[viewIcon]}
									onValueChange={(v) => v[0] && setViewIcon(v[0] as SidebarFavoriteIcon)}
								>
									{SIDEBAR_FAVORITE_ICONS.map((key) => {
										const Icon = VIEW_ICONS[key];
										return (
											<ToggleGroupItem key={key} value={key} aria-label={key} className="size-7 p-0">
												<Icon className="size-3.5" />
											</ToggleGroupItem>
										);
									})}
								</ToggleGroup>
							</Field>
						</FieldGroup>
						<div className="flex items-center justify-end gap-1.5">
							<Button variant="ghost" size="xs" onClick={() => setSavingView(false)}>Back</Button>
							<Button size="xs" onClick={commitSaveView}>Pin view</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-col">
						<div className="px-2 py-1.5">
							<div className="text-xs font-medium text-foreground">Pin to favorites rail</div>
							<div className="text-[11px] text-muted-foreground">One-click shortcuts for the sidebar</div>
						</div>
						<Separator className="my-1" />
						<button
							type="button"
							data-action="save-current-view"
							className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
							onClick={beginSaveView}
						>
							<span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-selection-mark/15 text-selection-mark">
								<BookmarkIcon className="size-3.5" />
							</span>
							<div className="min-w-0 flex-1">
								<div className="font-medium">Save current view…</div>
								<div className="truncate text-[11px] text-muted-foreground">{snap.summary}</div>
							</div>
						</button>

						<ScrollArea className="min-h-0 w-full *:data-[slot=scroll-area-viewport]:max-h-72">
							<div className="flex flex-col gap-1 pt-1">
								{unpinnedAgents.length > 0 ? (
									<div>
										<div className="px-2 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-faint uppercase">Agents</div>
										{unpinnedAgents.map((a) => (
											<button
												key={a.id}
												type="button"
												className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
												onClick={() => {
													s.pinFavorite({ kind: "agent", agent: a.id });
													setOpen(false);
												}}
											>
												<AgentAvatar agent={a} size="xs" />
												<span className="min-w-0 flex-1 truncate">{a.id}</span>
												<PinIcon className="size-3 shrink-0 text-muted-foreground" />
											</button>
										))}
									</div>
								) : null}

								{unpinnedFolders.length > 0 ? (
									<div>
										<div className="px-2 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-faint uppercase">Folders</div>
										{unpinnedFolders.slice(0, 8).map((dir) => (
											<button
												key={dir}
												type="button"
												className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
												onClick={() => {
													s.pinFavorite({ kind: "folder", folder: dir });
													setOpen(false);
												}}
											>
												<FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
												<span className="min-w-0 flex-1 truncate" title={tilde(dir)}>{s.projectName(dir)}</span>
												<PinIcon className="size-3 shrink-0 text-muted-foreground" />
											</button>
										))}
									</div>
								) : null}

								{unpinnedPresets.length > 0 ? (
									<div>
										<div className="px-2 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-faint uppercase">Quick views</div>
										{unpinnedPresets.map((preset) => {
											const Icon = VIEW_ICONS[preset.icon ?? "bookmark"];
											return (
												<button
													key={preset.label}
													type="button"
													className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
													onClick={() => {
														s.pinFavorite(preset);
														setOpen(false);
													}}
												>
													<Icon className="size-3.5 shrink-0 text-muted-foreground" />
													<span className="min-w-0 flex-1 truncate">{preset.label}</span>
													<PinIcon className="size-3 shrink-0 text-muted-foreground" />
												</button>
											);
										})}
									</div>
								) : null}
							</div>
						</ScrollArea>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}

/** Compact dialog for editing a pinned view's label/icon or a pinned folder's label/code/color. */
function EditFavoriteDialog({ favorite, onClose }: { favorite: SidebarFavorite; onClose: () => void }) {
	const s = store;
	const [label, setLabel] = useState(
		favorite.kind === "folder" ? (favorite.label ?? s.projectName(favorite.folder)) : favorite.kind === "view" ? favorite.label : (favorite.label ?? favorite.agent),
	);
	const [code, setCode] = useState(favorite.kind === "folder" ? (favorite.code ?? s.defaultFolderCode(favorite.folder)) : "");
	const [color, setColor] = useState(favorite.kind === "folder" ? (favorite.color ?? "") : "");
	const [icon, setIcon] = useState<SidebarFavoriteIcon>(favorite.kind === "view" ? (favorite.icon ?? "bookmark") : "bookmark");

	const save = () => {
		if (favorite.kind === "folder") {
			s.updateFavorite(favorite.id, {
				label: label.trim() || undefined,
				code: code.trim().slice(0, 3).toUpperCase() || undefined,
				color: isHex(color) ? color : undefined,
			});
		} else if (favorite.kind === "view") {
			s.updateFavorite(favorite.id, {
				label: label.trim() || favorite.label,
				icon,
			});
		}
		onClose();
	};

	return (
		<Dialog open onOpenChange={(open) => open || onClose()}>
			<DialogContent className="sm:max-w-sm">
				<DialogHeader>
					<DialogTitle>{favorite.kind === "folder" ? "Edit folder shortcut" : "Edit view shortcut"}</DialogTitle>
					<DialogDescription>
						{favorite.kind === "folder" ? tilde(favorite.folder) : "Customize how this view appears in the favorites rail."}
					</DialogDescription>
				</DialogHeader>
				<FieldGroup className="gap-3">
					<Field>
						<FieldLabel htmlFor="edit-fav-label">Label</FieldLabel>
						<Input
							id="edit-fav-label"
							autoFocus
							value={label}
							onChange={(e) => setLabel(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), save())}
						/>
					</Field>
					{favorite.kind === "folder" ? (
						<>
							<Field>
								<FieldLabel htmlFor="edit-fav-code">Tile monogram (1–3 chars)</FieldLabel>
								<Input
									id="edit-fav-code"
									maxLength={3}
									className="w-24 uppercase"
									value={code}
									onChange={(e) => setCode(e.target.value.toUpperCase())}
								/>
							</Field>
							<Field>
								<FieldLabel>Color</FieldLabel>
								<ToggleGroup
									variant="outline"
									size="sm"
									className="flex-wrap"
									value={[color || "auto"]}
									onValueChange={(v) => v[0] && setColor(v[0] === "auto" ? "" : v[0])}
								>
									<ToggleGroupItem value="auto">Auto</ToggleGroupItem>
									{SECTION_COLORS.map((c) => (
										<ToggleGroupItem key={c.hex} value={c.hex} aria-label={c.name} title={c.name} className="size-7 p-0">
											<span className="size-4 rounded-[4px]" style={{ backgroundColor: c.hex }} />
										</ToggleGroupItem>
									))}
								</ToggleGroup>
							</Field>
						</>
					) : (
						<Field>
							<FieldLabel>Icon</FieldLabel>
							<ToggleGroup
								variant="outline"
								size="sm"
								className="flex-wrap"
								value={[icon]}
								onValueChange={(v) => v[0] && setIcon(v[0] as SidebarFavoriteIcon)}
							>
								{SIDEBAR_FAVORITE_ICONS.map((key) => {
									const Icon = VIEW_ICONS[key];
									return (
										<ToggleGroupItem key={key} value={key} aria-label={key} className="size-7 p-0">
											<Icon className="size-3.5" />
										</ToggleGroupItem>
									);
								})}
							</ToggleGroup>
						</Field>
					)}
				</FieldGroup>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button onClick={save}>Save</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
