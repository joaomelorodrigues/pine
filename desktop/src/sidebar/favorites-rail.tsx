import {
	AudioLinesIcon,
	BookmarkIcon,
	BookOpenIcon,
	BotIcon,
	CheckIcon,
	ClockIcon,
	FilterIcon,
	FolderGit2Icon,
	FolderIcon,
	FolderTreeIcon,
	InboxIcon,
	LayersIcon,
	LayoutGridIcon,
	type LucideIcon,
	MessageCircleIcon,
	MinusIcon,
	PinIcon,
	PlusIcon,
	SettingsIcon,
	SparklesIcon,
	StarIcon,
	ZapIcon,
} from "lucide-react";
import { type CSSProperties, useId, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TileBadges } from "@/components/activity-row";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { isFavoriteInitials, SIDEBAR_FAVORITE_ICONS, type NonChatTab, type SidebarFavorite, type SidebarFavoriteIcon } from "../../electron/window-layout.ts";
import { LENS_LABEL, projectKey } from "../lenses.ts";
import { store, useModel } from "../model.ts";
import { SECTION_COLORS } from "../section-colors.ts";
import { tileStatusSummary } from "../standing.ts";
import { hasTileStatus, StatusVisibilityBeacon } from "../status-visibility.tsx";
import { AGENT_COLORS, isHex, onColor } from "../theme.ts";
import { shortcut, tilde } from "../text.ts";
import { usePointerReorderStack } from "./drag.ts";

/** Fixed width of the favorites icon rail in CSS pixels (matches `w-[52px]`). */
export const FAVORITES_RAIL_WIDTH = 52;

const VIEW_ICONS: Record<SidebarFavoriteIcon, LucideIcon> = {
	message: MessageCircleIcon,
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
	grid: LayoutGridIcon,
	events: AudioLinesIcon,
	files: FolderTreeIcon,
	settings: SettingsIcon,
	book: BookOpenIcon,
};

const QUICK_ASK_PRESET: Omit<Extract<SidebarFavorite, { kind: "ask" }>, "id"> = {
	kind: "ask",
	label: "Quick ask",
	icon: "message",
};

interface PagePreset {
	tab: NonChatTab;
	label: string;
	icon: SidebarFavoriteIcon;
	detail: string;
	keys?: string;
}

const PAGE_PRESETS: readonly PagePreset[] = [
	{ tab: "view", label: "Views", icon: "grid", detail: "Live views and overviews", keys: "⇧⌘O" },
	{ tab: "events", label: "Events", icon: "events", detail: "Live event log", keys: "⇧⌘L" },
	{ tab: "files", label: "Files", icon: "files", detail: "Browse pine's home" },
	{ tab: "settings", label: "Settings", icon: "settings", detail: "App and daemon settings", keys: "⌘," },
	{ tab: "manual", label: "Manual", icon: "book", detail: "Pine manual and reference" },
];

const PAGE_PRESET_BY_TAB: Record<NonChatTab, PagePreset> = Object.fromEntries(PAGE_PRESETS.map((p) => [p.tab, p])) as Record<NonChatTab, PagePreset>;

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

const tileGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Monogram, emoji, or icon folder tile drawn as a single crisp folder silhouette so it never reads as a rounded square. */
function FolderTile({
	code,
	icon: Icon,
	accent,
	active,
	size = "default",
}: {
	code?: string;
	icon?: LucideIcon;
	accent: string;
	active?: boolean;
	size?: "sm" | "default";
}) {
	const text = typeof code === "string" && code.trim() ? code.trim() : undefined;
	const emojiLike = Boolean(text && /[^a-z0-9]/i.test(text));
	const small = size === "sm";
	return (
		<span
			data-slot="folder-tile"
			style={{ "--folder-accent": accent } as CSSProperties}
			className={cn("relative flex shrink-0 items-center justify-center select-none", small ? "size-6" : "size-8")}
		>
			<svg
				viewBox="0 0 32 29"
				aria-hidden="true"
				className={cn("overflow-visible", small ? "size-6" : "size-8")}
			>
				<path
					d="M4.5 2H11.2C12.3 2 13.3 2.5 14 3.4L15.1 4.8C15.5 5.3 16.1 5.6 16.8 5.6H27.5C29.4 5.6 31 7.2 31 9.1V23.5C31 25.4 29.4 27 27.5 27H4.5C2.6 27 1 25.4 1 23.5V5.5C1 3.6 2.6 2 4.5 2Z"
					className={cn(
						"transition-[fill,stroke] duration-150",
						active
							? "fill-[color-mix(in_srgb,var(--folder-accent)_32%,var(--raised))] stroke-[color-mix(in_srgb,var(--folder-accent)_48%,transparent)]"
							: "fill-[color-mix(in_srgb,var(--folder-accent)_22%,var(--raised))] stroke-[color-mix(in_srgb,var(--folder-accent)_24%,transparent)] group-hover/tile:fill-[color-mix(in_srgb,var(--folder-accent)_28%,var(--raised))] group-hover/tile:stroke-[color-mix(in_srgb,var(--folder-accent)_38%,transparent)]",
					)}
					strokeWidth="1.15"
				/>
			</svg>
			<span
				className={cn(
					"pointer-events-none absolute inset-x-0 flex items-center justify-center",
					small ? "top-[5px] bottom-[1px]" : "top-[7px] bottom-[2px]",
					text
						? emojiLike
							? small
								? "text-[10px] leading-none"
								: "text-xs leading-none"
							: small
								? "text-[8.5px] font-semibold tracking-tight"
								: "text-[10.5px] font-semibold tracking-tight"
						: undefined,
				)}
				style={{ color: accent }}
			>
				{text ? text : Icon ? <Icon className={small ? "size-3" : "size-3.5"} /> : null}
			</span>
		</span>
	);
}

/**
 * Tile for a pinned sidebar view (and its mini preview inside the color swatches):
 * mirrors `AgentAvatar` for ordinary views, and uses `FolderTile` whenever the view is scoped to a folder or uses the folder icon.
 */
function ViewTile({
	icon,
	initials,
	color,
	active,
	folder,
	fallbackCode,
	size = "default",
}: {
	icon?: SidebarFavoriteIcon;
	initials?: string;
	color?: string;
	active?: boolean;
	folder?: boolean;
	fallbackCode?: string;
	size?: "sm" | "default";
}) {
	const safeColor = isHex(color) ? color.toLowerCase() : undefined;
	const text = typeof initials === "string" && initials.trim() ? initials.trim() : undefined;
	const Icon = VIEW_ICONS[icon ?? "bookmark"] ?? BookmarkIcon;

	if (folder || icon === "folder") {
		const accent = safeColor ?? (color && color.startsWith("var(") ? color : "var(--muted-foreground)");
		const innerIcon = !text && icon && icon !== "folder" ? Icon : undefined;
		const code = text ?? (!innerIcon ? fallbackCode : undefined);
		return <FolderTile code={code} icon={innerIcon} accent={accent} active={active} size={size} />;
	}

	const pair = Boolean(text && /[^a-z0-9]/i.test(text) && [...tileGraphemes.segment(text)].length === 2);
	const style = safeColor ? ({ "--tile-bg": safeColor, "--tile-on": onColor(safeColor) } as CSSProperties) : undefined;

	return (
		<span
			style={style}
			className={cn(
				"relative flex shrink-0 items-center justify-center overflow-hidden whitespace-nowrap select-none",
				size === "sm" ? "size-6 rounded-[6px] text-xs after:rounded-[6px]" : "size-8 rounded-lg text-sm after:rounded-lg",
				safeColor
					? "bg-(--tile-bg) text-(--tile-on) after:pointer-events-none after:absolute after:inset-0 after:border after:border-border after:mix-blend-darken dark:after:mix-blend-lighten"
					: active
						? "text-foreground"
						: "bg-secondary/80 text-muted-foreground",
				pair && "@container",
			)}
		>
			{text ? (
				<span className={cn("font-medium leading-none", pair && "text-[min(0.875rem,40cqi)]!")}>{text}</span>
			) : (
				<Icon className={size === "sm" ? "size-3.5" : "size-4"} />
			)}
		</span>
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
	const [editing, setEditing] = useState<SidebarFavorite>();
	const reorderItem = usePointerReorderStack(
		items.map((f) => f.id),
		(fromId, toId, edge) => s.reorderFavorites(fromId, toId, edge),
	);

	const onTileContextMenu = async (e: React.MouseEvent, fav: SidebarFavorite, index: number) => {
		e.preventDefault();
		const menu: MenuEntry[] = [];
		if (fav.kind === "divider") {
			if (index > 0) menu.push({ id: "up", label: "Move up" });
			if (index < items.length - 1) menu.push({ id: "down", label: "Move down" });
			if (menu.length) menu.push({ id: "sep-r", label: "", separator: true });
			menu.push({ id: "remove", label: "Remove divider", danger: true });
		} else {
			if (fav.kind === "ask" || fav.kind === "tab") {
				menu.push({ id: "edit", label: "Edit label, icon & color…" });
				menu.push({ id: "sep-q", label: "", separator: true });
			} else if (fav.kind === "agent") {
				menu.push({ id: "new", label: `New conversation with ${fav.agent}` });
				menu.push({ id: "sep-a", label: "", separator: true });
			} else if (fav.kind === "view") {
				menu.push({ id: "edit", label: "Edit label, icon & color…" });
				menu.push({ id: "update-view", label: "Update to current sidebar view" });
				menu.push({ id: "sep-v", label: "", separator: true });
			} else {
				menu.push({ id: "edit", label: "Edit label & color…" });
				menu.push({ id: "sep-f", label: "", separator: true });
			}
			if (index > 0) menu.push({ id: "up", label: "Move up" });
			if (index < items.length - 1) menu.push({ id: "down", label: "Move down" });
			if (items[index + 1]?.kind !== "divider") menu.push({ id: "divider-below", label: "Add divider below" });
			menu.push({ id: "sep-r", label: "", separator: true });
			menu.push({ id: "remove", label: "Unpin from favorites", danger: true });
		}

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
				sort: snap.sort,
				filters: snap.filters.length ? snap.filters : undefined,
			});
		} else if (picked === "divider-below") {
			s.pinFavorite({ kind: "divider" }, fav.id);
		} else if (picked === "up") {
			s.moveFavorite(fav.id, -1);
		} else if (picked === "down") {
			s.moveFavorite(fav.id, 1);
		} else if (picked === "remove") {
			s.removeFavorite(fav.id);
		}
	};

	const tooltipOf = (fav: SidebarFavorite): { title: string; detail?: string; keys?: string } => {
		if (fav.kind === "divider") {
			return { title: "Divider", detail: "Drag to reorder · Right-click to remove" };
		}
		if (fav.kind === "ask") {
			const main = s.mainAgent();
			return {
				title: fav.label || "Quick ask",
				detail: main ? `Ask ${main.id} in a new conversation` : "Ask a question in a new conversation",
				keys: "⌘J",
			};
		}
		if (fav.kind === "tab") {
			const preset = PAGE_PRESET_BY_TAB[fav.tab];
			return {
				title: fav.label || preset.label,
				detail: fav.tab === "view" && s.view ? `Views · ${s.view}` : preset.detail,
				keys: preset.keys,
			};
		}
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
				"flex min-h-0 w-[52px] flex-none flex-col items-center border-r pb-2 transition-colors duration-200 select-none bg-transparent",
				standalone || mobile ? "border-transparent" : "border-line-soft/80",
			)}
		>
			<ScrollArea className="-mt-2 min-h-0 w-full flex-1 *:data-[slot=scroll-area-scrollbar]:hidden">
				<div className="flex w-full flex-col items-center gap-3.5 pt-2 pb-1">
					{items.map((fav, index) => {
						const reorder = reorderItem(fav.id);
						const tip = tooltipOf(fav);

						if (fav.kind === "divider") {
							return (
								<div
									key={fav.id}
									ref={reorder.ref}
									data-slot="favorite-divider"
									data-favorite-id={fav.id}
									data-favorite-kind="divider"
									data-dragging={reorder.isDragging || undefined}
									style={reorder.wellStyle}
									className={cn(
										"relative flex h-1 w-full items-center justify-center",
										reorder.stackDragging && !reorder.isDragging && "transition-transform duration-150 ease-out",
										reorder.isDragging && "z-20",
									)}
								>
									<HoverTooltip disabled={reorder.stackDragging}>
										<TooltipTrigger
											render={
												<button
													type="button"
													aria-label="Divider"
													{...reorder.headerProps}
													className={cn(
														"group/divider flex h-4 w-8 items-center justify-center rounded-sm transition-[background-color,box-shadow] outline-none focus-visible:ring-1 focus-visible:ring-ring",
														reorder.isDragging
															? "cursor-grabbing bg-accent/80 shadow-sm ring-1 ring-ring/40"
															: "cursor-grab hover:bg-accent/50",
													)}
													onContextMenu={(e) => void onTileContextMenu(e, fav, index)}
												/>
											}
										>
											<Separator className="w-5! transition-colors group-hover/divider:bg-foreground/40" />
										</TooltipTrigger>
										<TooltipContent side="right">
											<div className="flex flex-col gap-0.5">
												<div className="font-medium">{tip.title}</div>
												{tip.detail ? <div className="text-background/75">{tip.detail}</div> : null}
											</div>
										</TooltipContent>
									</HoverTooltip>
								</div>
							);
						}

						const active = fav.kind === "ask" ? s.quickAsk : fav.kind === "tab" ? s.active?.kind === fav.tab : activeId === fav.id;
						const status = s.favoriteBadge(fav);
						const statusText = tileStatusSummary(status);
						const agentInfo = fav.kind === "agent" ? (s.sidebarAgent(fav.agent) ?? { id: fav.agent }) : undefined;
						const isFolderTile =
							fav.kind === "folder" ||
							(fav.kind === "view" && (Boolean(fav.folder) || fav.icon === "folder")) ||
							((fav.kind === "ask" || fav.kind === "tab") && fav.icon === "folder");
						const folderColor =
							fav.kind === "folder"
								? (isHex(fav.color) ? fav.color : s.sectionColor(projectKey(fav.folder)) ?? fallbackFolderColor(fav.folder))
								: fav.kind === "view" && fav.folder
									? (isHex(fav.color) ? fav.color : s.sectionColor(projectKey(fav.folder)) ?? fallbackFolderColor(fav.folder))
									: undefined;
						const dimmed = fav.kind === "tab" && s.waitingForDaemon && fav.tab !== "settings";

						return (
							<div
								key={fav.id}
								ref={reorder.ref}
								data-slot="favorite-tile"
								data-favorite-id={fav.id}
								data-favorite-kind={fav.kind}
								data-favorite-tab={fav.kind === "tab" ? fav.tab : undefined}
								data-active={active || undefined}
								data-dragging={reorder.isDragging || undefined}
								style={reorder.wellStyle}
								className={cn(
									"relative flex w-full items-center justify-center",
									reorder.stackDragging && !reorder.isDragging && "transition-transform duration-150 ease-out",
									reorder.isDragging && "z-20",
								)}
							>
								{fav.kind === "agent" ? <StatusVisibilityBeacon agent={fav.agent} full enabled={hasTileStatus(status)} /> : null}
								{active && !reorder.isDragging ? <span className="pointer-events-none absolute left-0 h-5 w-[3px] rounded-r-full bg-selection-mark" /> : null}
								<HoverTooltip disabled={reorder.stackDragging}>
									<TooltipTrigger
										render={
											<button
												type="button"
												aria-label={statusText ? `${tip.title} · ${statusText}` : tip.title}
												aria-pressed={active}
												aria-disabled={dimmed || undefined}
												{...reorder.headerProps}
												className={cn(
													"group/tile relative flex size-8 items-center justify-center rounded-lg transition-[background-color,color,transform,box-shadow,opacity] outline-none focus-visible:ring-1 focus-visible:ring-ring",
													isFolderTile
														? "bg-transparent"
														: active
															? "bg-active-fill text-foreground"
															: "text-muted-foreground hover:bg-accent hover:text-foreground",
													dimmed && "opacity-50",
													reorder.isDragging && "scale-105 cursor-grabbing shadow-md ring-1 ring-ring/40",
												)}
												onClick={() => {
													s.activateFavorite(fav, { closed: standalone });
													if (fav.kind !== "ask" && fav.kind !== "tab") onActivate?.();
												}}
												onContextMenu={(e) => void onTileContextMenu(e, fav, index)}
											/>
										}
									>
										{fav.kind === "ask" ? (
											<ViewTile
												icon={fav.icon ?? "message"}
												initials={fav.initials}
												color={fav.color}
												active={active}
											/>
										) : fav.kind === "tab" ? (
											<ViewTile
												icon={fav.icon ?? PAGE_PRESET_BY_TAB[fav.tab].icon}
												initials={fav.initials}
												color={fav.color}
												active={active}
											/>
										) : fav.kind === "agent" && agentInfo ? (
											<AgentAvatar agent={agentInfo} size="default" className="size-8" />
										) : fav.kind === "folder" ? (
											<FolderTile code={/[^a-z0-9]/i.test(fav.code ?? "") ? fav.code! : (fav.code || s.defaultFolderCode(fav.folder)).toUpperCase()} accent={folderColor!} active={active} />
										) : fav.kind === "view" ? (
											<ViewTile
												icon={fav.icon}
												initials={fav.initials}
												color={fav.color ?? folderColor}
												active={active}
												folder={Boolean(fav.folder)}
												fallbackCode={fav.folder ? s.defaultFolderCode(fav.folder) : undefined}
											/>
										) : null}
										<TileBadges status={status} size="default" ringClass="ring-muted" />
									</TooltipTrigger>
									<TooltipContent side="right">
										<div className="flex flex-col gap-0.5">
											<div className="flex items-center gap-1.5 font-medium">
												<span>{tip.title}</span>
												{tip.keys ? <Kbd>{shortcut(tip.keys)}</Kbd> : null}
											</div>
											{tip.detail ? <div className="text-background/75">{tip.detail}</div> : null}
											{statusText ? <div className="text-background/90">{statusText}</div> : null}
										</div>
									</TooltipContent>
								</HoverTooltip>
							</div>
						);
					})}

					{items.length > 0 && items[items.length - 1]?.kind !== "divider" ? <Separator className="w-5!" /> : null}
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
	const [viewInitials, setViewInitials] = useState("");
	const [viewColor, setViewColor] = useState("");

	const snap = s.currentViewSnapshot();
	const pinnedAgents = new Set(pinned.filter((f): f is Extract<SidebarFavorite, { kind: "agent" }> => f.kind === "agent").map((f) => f.agent));
	const pinnedFolders = new Set(pinned.filter((f): f is Extract<SidebarFavorite, { kind: "folder" }> => f.kind === "folder").map((f) => f.folder));
	const pinnedTabs = new Set(pinned.filter((f): f is Extract<SidebarFavorite, { kind: "tab" }> => f.kind === "tab").map((f) => f.tab));
	const unpinnedAgents = s.agents.filter((a) => !pinnedAgents.has(a.id));
	const unpinnedFolders = s.knownFolders().filter((dir) => !pinnedFolders.has(dir));
	const unpinnedPages = PAGE_PRESETS.filter((p) => !pinnedTabs.has(p.tab));
	const hasQuickAsk = pinned.some((f) => f.kind === "ask");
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

	const trimmedInitials = viewInitials.trim();
	const initialsValid = !viewInitials || isFavoriteInitials(trimmedInitials);

	const beginSaveView = () => {
		setViewName(snap.defaultLabel);
		setViewIcon(snap.folder ? "folder" : snap.lens === "work" ? "layers" : snap.lens === "automations" ? "zap" : snap.filters.includes("unread") ? "inbox" : snap.filters.includes("pinned") ? "star" : "bookmark");
		setViewInitials("");
		setViewColor("");
		setSavingView(true);
	};

	const commitSaveView = () => {
		if (!initialsValid) return;
		const label = viewName.trim() || snap.defaultLabel;
		const safeColor = isHex(viewColor) ? viewColor.toLowerCase() : undefined;
		s.pinFavorite({
			kind: "view",
			label,
			icon: viewIcon,
			...(trimmedInitials ? { initials: trimmedInitials } : {}),
			...(safeColor ? { color: safeColor } : {}),
			lens: snap.lens,
			...(snap.scope.length ? { scope: snap.scope } : {}),
			...(snap.folder ? { folder: snap.folder } : {}),
			...(snap.group?.length ? { group: snap.group } : {}),
			...(snap.sort ? { sort: snap.sort } : {}),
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
									aria-label="Pin to favorites rail"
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
				<TooltipContent side="right">Pin to favorites rail</TooltipContent>
			</HoverTooltip>

			<PopoverContent
				side="right"
				align="end"
				sideOffset={8}
				className={savingView ? "w-auto max-w-(--available-width)" : "w-64 p-1.5"}
				data-slot="favorites-add-popover"
			>
				{savingView ? (
					<div className="flex flex-col gap-3">
						<div>
							<div className="font-medium text-foreground">Save current sidebar view</div>
							<div className="truncate text-xs text-muted-foreground">{snap.summary}</div>
						</div>
						<FieldGroup className="gap-3">
							<Field>
								<FieldLabel htmlFor="fav-view-name">Name</FieldLabel>
								<Input
									id="fav-view-name"
									autoFocus
									value={viewName}
									onChange={(e) => setViewName(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commitSaveView())}
									placeholder={snap.defaultLabel}
								/>
							</Field>
							<ViewStyleFields
								icon={viewIcon}
								initials={viewInitials}
								color={viewColor}
								folder={Boolean(snap.folder)}
								fallbackCode={snap.folder ? s.defaultFolderCode(snap.folder) : undefined}
								onIcon={(next) => {
									setViewIcon(next);
									setViewInitials("");
								}}
								onInitials={setViewInitials}
								onColor={setViewColor}
								onSubmit={commitSaveView}
							/>
						</FieldGroup>
						<div className="flex items-center justify-end gap-1.5">
							<Button variant="ghost" size="sm" onClick={() => setSavingView(false)}>Back</Button>
							<Button size="sm" disabled={!initialsValid} onClick={commitSaveView}>Pin view</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-col">
						<div className="px-2 py-1.5">
							<div className="text-xs font-medium text-foreground">Pin to favorites rail</div>
							<div className="text-[11px] text-muted-foreground">One-click shortcuts and dividers</div>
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

								{!hasQuickAsk || unpinnedPresets.length > 0 ? (
									<div>
										<div className="px-2 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-faint uppercase">Quick views</div>
										{!hasQuickAsk ? (
											<button
												type="button"
												data-action="pin-quick-ask"
												className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
												onClick={() => {
													s.pinFavorite(QUICK_ASK_PRESET);
													setOpen(false);
												}}
											>
												<MessageCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
												<span className="min-w-0 flex-1 truncate">Quick ask</span>
												<Kbd className="shrink-0">{shortcut("⌘J")}</Kbd>
												<PinIcon className="size-3 shrink-0 text-muted-foreground" />
											</button>
										) : null}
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

								{unpinnedPages.length > 0 ? (
									<div>
										<div className="px-2 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-faint uppercase">Pages</div>
										{unpinnedPages.map((page) => {
											const Icon = VIEW_ICONS[page.icon];
											return (
												<button
													key={page.tab}
													type="button"
													data-action={`pin-tab-${page.tab}`}
													className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
													onClick={() => {
														s.pinFavorite({ kind: "tab", tab: page.tab });
														setOpen(false);
													}}
												>
													<Icon className="size-3.5 shrink-0 text-muted-foreground" />
													<span className="min-w-0 flex-1 truncate">{page.label}</span>
													{page.keys ? <Kbd className="shrink-0">{shortcut(page.keys)}</Kbd> : null}
													<PinIcon className="size-3 shrink-0 text-muted-foreground" />
												</button>
											);
										})}
									</div>
								) : null}
							</div>
						</ScrollArea>

						<Separator className="my-1" />
						<button
							type="button"
							data-action="pin-divider"
							className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
							onClick={() => {
								s.pinFavorite({ kind: "divider" });
								setOpen(false);
							}}
						>
							<MinusIcon className="size-3.5 shrink-0 text-muted-foreground" />
							<span className="min-w-0 flex-1 truncate">Add divider</span>
							<PlusIcon className="size-3 shrink-0 text-muted-foreground" />
						</button>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}

/**
 * Color, custom icon (emoji or 1–2 chars), and preset icon fields for a pinned view,
 * matching `AgentAvatarPicker`: None + live-preview swatches, Other color picker, and custom text/emoji with None clear.
 */
function ViewStyleFields({
	icon,
	initials,
	color,
	folder,
	fallbackCode,
	onIcon,
	onInitials,
	onColor,
	onSubmit,
}: {
	icon: SidebarFavoriteIcon;
	initials: string;
	color: string;
	folder?: boolean;
	fallbackCode?: string;
	onIcon: (icon: SidebarFavoriteIcon) => void;
	onInitials: (initials: string) => void;
	onColor: (color: string) => void;
	onSubmit?: () => void;
}) {
	const field = useId();
	const safeColor = isHex(color) ? color.toLowerCase() : undefined;
	const colorChoice = !safeColor ? "none" : AGENT_COLORS.some((c) => c.hex === safeColor) ? safeColor : "other";
	const trimmed = initials.trim();
	const initialsValid = !initials || isFavoriteInitials(trimmed);
	const previewInitials = initialsValid && trimmed ? trimmed : undefined;

	return (
		<>
			<Field>
				<FieldLabel>Color</FieldLabel>
				<ToggleGroup
					aria-label="Color"
					variant="outline"
					size="sm"
					className="max-w-full flex-wrap"
					value={[colorChoice]}
					onValueChange={(v) => v[0] && v[0] !== "other" && onColor(v[0] === "none" ? "" : v[0])}
				>
					<ToggleGroupItem value="none" data-color="none">None</ToggleGroupItem>
					{AGENT_COLORS.map((c) => (
						<ToggleGroupItem key={c.hex} className="relative" value={c.hex} data-color={c.hex} aria-label={c.name} title={c.name}>
							{colorChoice === c.hex ? <CheckIcon aria-hidden className="absolute top-0.5 right-0 size-2.5" /> : null}
							<ViewTile icon={icon} initials={previewInitials} color={c.hex} folder={folder} fallbackCode={fallbackCode} size="sm" />
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</Field>
			<Field orientation="horizontal">
				<FieldLabel htmlFor={`${field}-other`}>Other</FieldLabel>
				<Input
					id={`${field}-other`}
					name="color"
					type="color"
					className="w-10 shrink-0 p-0.5"
					value={safeColor ?? "#808080"}
					onChange={(e) => onColor(e.target.value.toLowerCase())}
				/>
			</Field>
			<Field orientation="horizontal" data-invalid={!initialsValid || undefined}>
				<FieldContent>
					<FieldLabel htmlFor={`${field}-initials`}>Custom icon</FieldLabel>
					{!initialsValid ? <FieldError>One or two characters or an emoji.</FieldError> : null}
				</FieldContent>
				<InputGroup className="w-36 shrink-0">
					<InputGroupInput
						id={`${field}-initials`}
						data-field="view-initials"
						aria-invalid={!initialsValid || undefined}
						placeholder="Emoji or AB"
						value={initials}
						onChange={(e) => onInitials(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), onSubmit?.())}
					/>
					{initials ? (
						<InputGroupAddon align="inline-end">
							<InputGroupButton data-action="initials-none" onClick={() => onInitials("")}>None</InputGroupButton>
						</InputGroupAddon>
					) : null}
				</InputGroup>
			</Field>
			<Field>
				<FieldLabel>Icon</FieldLabel>
				<ToggleGroup
					aria-label="Icon"
					variant="outline"
					size="sm"
					className="max-w-full flex-wrap"
					value={trimmed ? [] : [icon]}
					onValueChange={(v) => v[0] && onIcon(v[0] as SidebarFavoriteIcon)}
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
		</>
	);
}

/** Dialog for editing a pinned view's label/icon/emoji/color or a pinned folder's label/code/color. */
function EditFavoriteDialog({ favorite, onClose }: { favorite: SidebarFavorite; onClose: () => void }) {
	const s = store;
	const field = useId();
	const [label, setLabel] = useState(
		favorite.kind === "folder"
			? (favorite.label ?? s.projectName(favorite.folder))
			: favorite.kind === "view"
				? favorite.label
				: favorite.kind === "ask"
					? (favorite.label ?? "Quick ask")
					: favorite.kind === "tab"
						? (favorite.label ?? PAGE_PRESET_BY_TAB[favorite.tab].label)
						: favorite.kind === "agent"
							? (favorite.label ?? favorite.agent)
							: "",
	);
	const [code, setCode] = useState(favorite.kind === "folder" ? (favorite.code ?? s.defaultFolderCode(favorite.folder)) : "");
	const [color, setColor] = useState(
		favorite.kind === "folder" || favorite.kind === "view" || favorite.kind === "ask" || favorite.kind === "tab"
			? (favorite.color ?? "")
			: "",
	);
	const [icon, setIcon] = useState<SidebarFavoriteIcon>(
		favorite.kind === "view"
			? (favorite.icon ?? "bookmark")
			: favorite.kind === "ask"
				? (favorite.icon ?? "message")
				: favorite.kind === "tab"
					? (favorite.icon ?? PAGE_PRESET_BY_TAB[favorite.tab].icon)
					: "bookmark",
	);
	const [initials, setInitials] = useState(
		favorite.kind === "view" || favorite.kind === "ask" || favorite.kind === "tab" ? (favorite.initials ?? "") : "",
	);

	const trimmedInitials = initials.trim();
	const trimmedCode = code.trim();
	const codeParts = trimmedCode ? [...tileGraphemes.segment(trimmedCode)].map((g) => g.segment) : [];
	const codeValid = !trimmedCode || (trimmedCode.length <= 32 && !/[\p{White_Space}\p{Cc}]/u.test(trimmedCode) && codeParts.length <= 3);
	const isStyledShortcut = favorite.kind === "view" || favorite.kind === "ask" || favorite.kind === "tab";
	const valid = isStyledShortcut ? (!initials || isFavoriteInitials(trimmedInitials)) : favorite.kind === "folder" ? codeValid : true;
	const safeColor = isHex(color) ? color.toLowerCase() : undefined;
	const folderColorChoice = !safeColor ? "auto" : SECTION_COLORS.some((c) => c.hex === safeColor) ? safeColor : "other";

	const save = () => {
		if (!valid) return;
		if (favorite.kind === "folder") {
			const cleanCode = trimmedCode ? (/[^a-z0-9]/i.test(trimmedCode) ? trimmedCode : trimmedCode.toUpperCase()) : undefined;
			s.updateFavorite(favorite.id, {
				label: label.trim() || undefined,
				code: cleanCode,
				color: safeColor,
			});
		} else if (favorite.kind === "view") {
			s.updateFavorite(favorite.id, {
				label: label.trim() || favorite.label,
				icon,
				initials: trimmedInitials || undefined,
				color: safeColor,
			});
		} else if (favorite.kind === "ask" || favorite.kind === "tab") {
			s.updateFavorite(favorite.id, {
				label: label.trim() || undefined,
				icon,
				initials: trimmedInitials || undefined,
				color: safeColor,
			});
		}
		onClose();
	};

	return (
		<Dialog open onOpenChange={(open) => open || onClose()}>
			<DialogContent className={cn("flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden", isStyledShortcut ? "sm:max-w-lg" : "sm:max-w-sm")}>
				<DialogHeader className="shrink-0">
					<DialogTitle>
						{favorite.kind === "folder"
							? "Edit folder shortcut"
							: favorite.kind === "ask"
								? "Edit quick ask shortcut"
								: favorite.kind === "tab"
									? `Edit ${PAGE_PRESET_BY_TAB[favorite.tab].label.toLowerCase()} shortcut`
									: "Edit view shortcut"}
					</DialogTitle>
					<DialogDescription>
						{favorite.kind === "folder"
							? tilde(favorite.folder)
							: favorite.kind === "ask"
								? "Customize how Quick ask appears in the favorites rail."
								: favorite.kind === "tab"
									? `Customize how ${PAGE_PRESET_BY_TAB[favorite.tab].label} appears in the favorites rail.`
									: "Customize how this view appears in the favorites rail."}
					</DialogDescription>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex min-h-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<FieldGroup className="gap-3 px-4">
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
							<Field data-invalid={!codeValid || undefined}>
								<FieldLabel htmlFor="edit-fav-code">Tile icon or monogram (1–3 chars)</FieldLabel>
								<Input
									id="edit-fav-code"
									aria-invalid={!codeValid || undefined}
									className="w-28"
									value={code}
									onChange={(e) => {
										const v = e.target.value;
										setCode(/^[a-z0-9]*$/i.test(v) ? v.toUpperCase() : v);
									}}
									onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), save())}
								/>
								{!codeValid ? <FieldError>Up to three characters or an emoji.</FieldError> : null}
							</Field>
							<Field>
								<FieldLabel>Color</FieldLabel>
								<ToggleGroup
									variant="outline"
									size="sm"
									className="flex-wrap"
									value={[folderColorChoice]}
									onValueChange={(v) => v[0] && v[0] !== "other" && setColor(v[0] === "auto" ? "" : v[0])}
								>
									<ToggleGroupItem value="auto">Auto</ToggleGroupItem>
									{SECTION_COLORS.map((c) => (
										<ToggleGroupItem key={c.hex} value={c.hex} aria-label={c.name} title={c.name} className="relative size-7 p-0">
											{folderColorChoice === c.hex ? <CheckIcon aria-hidden className="absolute top-0.5 right-0 size-2.5" /> : null}
											<span className="size-4 rounded-[4px]" style={{ backgroundColor: c.hex }} />
										</ToggleGroupItem>
									))}
								</ToggleGroup>
							</Field>
							<Field orientation="horizontal">
								<FieldLabel htmlFor={`${field}-folder-other`}>Other</FieldLabel>
								<Input
									id={`${field}-folder-other`}
									name="color"
									type="color"
									className="w-10 shrink-0 p-0.5"
									value={safeColor ?? "#808080"}
									onChange={(e) => setColor(e.target.value.toLowerCase())}
								/>
							</Field>
						</>
					) : (
						<ViewStyleFields
							icon={icon}
							initials={initials}
							color={color}
							folder={favorite.kind === "view" && Boolean(favorite.folder)}
							fallbackCode={favorite.kind === "view" && favorite.folder ? s.defaultFolderCode(favorite.folder) : undefined}
							onIcon={(next) => {
								setIcon(next);
								setInitials("");
							}}
							onInitials={setInitials}
							onColor={setColor}
							onSubmit={save}
						/>
					)}
						</FieldGroup>
					</ScrollContent>
				</ScrollArea>
				<DialogFooter className="shrink-0">
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button disabled={!valid} onClick={save}>Save</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
