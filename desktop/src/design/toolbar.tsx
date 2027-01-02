import {
	ArrowLeftRightIcon,
	ChevronDownIcon,
	DownloadIcon,
	EllipsisIcon,
	EyeIcon,
	FilePlus2Icon,
	FileTextIcon,
	FolderOpenIcon,
	ImageIcon,
	Maximize2Icon,
	MaximizeIcon,
	MessageSquarePlusIcon,
	MinimizeIcon,
	MousePointer2Icon,
	PanelBottomIcon,
	PanelRightIcon,
	PencilIcon,
	PlusIcon,
	Redo2Icon,
	RotateCwIcon,
	Trash2Icon,
	Undo2Icon,
	UploadIcon,
	ZoomInIcon,
	ZoomOutIcon,
} from "lucide-react";
import { memo, type RefObject, useMemo, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { matchesAllWords } from "../search.ts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { DesignFrameLayout, DesignPreset, DesignScope, DesignWorkspaceInfo } from "../../../src/design.ts";
import type { ToolMode } from "./types.ts";
import { agentName } from "../agent-names.ts";

export interface DesignToolbarProps {
	agent: string;
	workspace?: DesignWorkspaceInfo;
	workspaceScope: DesignScope;
	workspaces: DesignWorkspaceInfo[];
	activeFrame?: DesignFrameLayout;
	mode: ToolMode;
	inspectorOpen: boolean;
	inspectorWide: boolean;
	fullscreen: boolean;
	canUndo: boolean;
	canRedo: boolean;
	saving: boolean;
	exporting?: string;
	pinCount: number;
	zoomReadoutRef: RefObject<HTMLSpanElement | null>;
	onPickerOpen: () => void;
	onOpenWorkspace: (slug: string, scope: DesignScope, firstFile?: string) => void;
	onCloseWorkspace: () => void;
	onCreateWorkspace: (preset: DesignPreset, scope?: DesignScope) => void;
	onAddFrame: (preset: DesignPreset) => void;
	onTriggerFilePicker: (target: "current" | "new", scope?: DesignScope) => void;
	onOpenFolder: (scope?: DesignScope) => void;
	onRenameWorkspace: () => void;
	onMoveWorkspaceScope: (toScope: DesignScope) => void;
	onRefreshWorkspace: () => void;
	onFitAll: () => void;
	onDeleteWorkspace: () => void;
	onModeChange: (mode: ToolMode) => void;
	onZoomStep: (delta: number) => void;
	onUndo: () => void;
	onRedo: () => void;
	onOpenNotes: () => void;
	onExportFile: (file: string, format: "pdf" | "png", scale?: number) => void;
	onExportHtml: (file: string) => void;
	onToggleInspector: () => void;
	onToggleFullscreen: () => void;
}

const FRAME_PRESETS: ReadonlyArray<{ preset: DesignPreset; addLabel: string; newLabel: string }> = [
	{ preset: "flyer-a4", addLabel: "Add A4 Flyer", newLabel: "New design (A4 Flyer)" },
	{ preset: "desktop", addLabel: "Add Webpage", newLabel: "New design (Webpage)" },
	{ preset: "slide", addLabel: "Add Slide (16:9)", newLabel: "New design (Slide 16:9)" },
	{ preset: "square", addLabel: "Add Social Post", newLabel: "New design (Social Post)" },
];

export const DesignToolbar = memo(function DesignToolbar({
	agent,
	workspace,
	workspaceScope,
	workspaces,
	activeFrame,
	mode,
	inspectorOpen,
	inspectorWide,
	fullscreen,
	canUndo,
	canRedo,
	saving,
	exporting,
	pinCount,
	zoomReadoutRef,
	onPickerOpen,
	onOpenWorkspace,
	onCloseWorkspace,
	onCreateWorkspace,
	onAddFrame,
	onTriggerFilePicker,
	onOpenFolder,
	onRenameWorkspace,
	onMoveWorkspaceScope,
	onRefreshWorkspace,
	onFitAll,
	onDeleteWorkspace,
	onModeChange,
	onZoomStep,
	onUndo,
	onRedo,
	onOpenNotes,
	onExportFile,
	onExportHtml,
	onToggleInspector,
	onToggleFullscreen,
}: DesignToolbarProps) {
	// Isolated locally so opening or typing in the workspace search never re-renders the canvas or inspector.
	const [pickerOpen, setPickerOpen] = useState(false);
	const isMac = typeof document !== "undefined" && document.documentElement.dataset.platform === "darwin";
	const { sessionWorkspaces, agentWorkspaces } = useMemo(() => {
		const session: DesignWorkspaceInfo[] = [];
		const shared: DesignWorkspaceInfo[] = [];
		for (const w of workspaces) {
			if (w.scope === "session") session.push(w);
			else shared.push(w);
		}
		return { sessionWorkspaces: session, agentWorkspaces: shared };
	}, [workspaces]);
	const activeValue = workspace ? `${workspaceScope}:${workspace.slug}` : undefined;

	const fullscreenButton = (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						variant={fullscreen ? "secondary" : "ghost"}
						size="icon-xs"
						data-action="design-fullscreen"
						aria-pressed={fullscreen}
						aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
						onClick={onToggleFullscreen}
					/>
				}
			>
				{fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
			</TooltipTrigger>
			<TooltipContent>
				{fullscreen ? (
					<>
						Exit fullscreen
						<Kbd>Esc</Kbd>
					</>
				) : (
					"Fullscreen"
				)}
			</TooltipContent>
		</HoverTooltip>
	);

	return (
		<div
			data-slot="design-toolbar"
			className={cn(
				"flex flex-none flex-wrap items-center gap-1.5 border-b border-line-soft bg-background px-2.5 py-1.5 @2xl:flex-nowrap",
				fullscreen && [
					"min-h-12 pt-2.5 pb-1.5 [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag] [&_[role=tab]]:[-webkit-app-region:no-drag]",
					isMac ? "pl-[max(0.625rem,var(--spacing-window-buttons))]" : "pr-[max(0.625rem,var(--spacing-window-controls))]",
				],
			)}
		>
			{/* Searchable Workspace Switcher */}
			<Popover
				open={pickerOpen}
				onOpenChange={(open) => {
					setPickerOpen(open);
					if (open) onPickerOpen();
				}}
			>
				<PopoverTrigger
					render={
						<Button
							variant="outline"
							size="sm"
							data-slot="design-workspace-picker"
							className={cn("min-w-0 max-w-52 justify-between", workspace && "max-w-[min(13rem,calc(100%-9.75rem))] shrink")}
						/>
					}
				>
					<span className="truncate">{workspace ? workspace.name : "Workspaces"}</span>
					{workspace ? (
						<Badge variant="secondary" className="px-1 py-0 font-mono text-[10px]">{workspace.frames.length}</Badge>
					) : null}
					<ChevronDownIcon data-icon="inline-end" />
				</PopoverTrigger>
				<PopoverContent align="start" className="max-w-(--available-width) gap-0 p-0">
					<Command
						loop
						defaultValue={activeValue}
						className="h-auto"
						filter={(value, query, keywords) => {
							const term = query.trim();
							if (!term) return 1;
							const slug = value.includes(":") ? value.slice(value.indexOf(":") + 1) : value;
							return matchesAllWords(term, slug, ...(keywords ?? [])) ? 1 : 0;
						}}
					>
						<CommandInput autoFocus data-slot="design-workspace-search" aria-label="Search workspaces" placeholder="Search workspaces…" />
						<CommandList className="max-h-[min(16rem,calc(var(--available-height)-87px))]">
							<CommandEmpty>{workspaces.length ? "No matching workspaces." : "No saved workspaces yet."}</CommandEmpty>
							{sessionWorkspaces.length ? (
								<CommandGroup heading="This session" data-group="session">
									{sessionWorkspaces.map((w) => {
										const checked = workspaceScope === "session" && w.slug === workspace?.slug;
										return (
											<CommandItem
												key={`session:${w.slug}`}
												value={`session:${w.slug}`}
												keywords={[w.name]}
												data-workspace-item={w.slug}
												data-workspace-scope="session"
												data-checked={checked}
												aria-current={checked || undefined}
												onSelect={() => {
													setPickerOpen(false);
													onOpenWorkspace(w.slug, "session", w.frames[0]?.file);
												}}
											>
												<span className="min-w-0 flex-1 wrap-anywhere">{w.name}</span>
												<span className="shrink-0 font-mono text-xs text-muted-foreground">
													{w.frames.length === 1 ? "1 frame" : `${w.frames.length} frames`}
												</span>
											</CommandItem>
										);
									})}
								</CommandGroup>
							) : null}
							{sessionWorkspaces.length && agentWorkspaces.length ? <CommandSeparator /> : null}
							{agentWorkspaces.length ? (
								<CommandGroup heading={`Agent (${agentName(agent)})`} data-group="agent">
									{agentWorkspaces.map((w) => {
										const checked = workspaceScope === "agent" && w.slug === workspace?.slug;
										return (
											<CommandItem
												key={`agent:${w.slug}`}
												value={`agent:${w.slug}`}
												keywords={[w.name]}
												data-workspace-item={w.slug}
												data-workspace-scope="agent"
												data-checked={checked}
												aria-current={checked || undefined}
												onSelect={() => {
													setPickerOpen(false);
													onOpenWorkspace(w.slug, "agent", w.frames[0]?.file);
												}}
											>
												<span className="min-w-0 flex-1 wrap-anywhere">{w.name}</span>
												<span className="shrink-0 font-mono text-xs text-muted-foreground">
													{w.frames.length === 1 ? "1 frame" : `${w.frames.length} frames`}
												</span>
											</CommandItem>
										);
									})}
								</CommandGroup>
							) : null}
						</CommandList>
					</Command>
					<Separator />
					<div className="flex items-center gap-1 p-1.5">
						<Button
							size="xs"
							data-action="design-new"
							className="flex-1 justify-start"
							onClick={() => {
								setPickerOpen(false);
								onCreateWorkspace("flyer-a4", "session");
							}}
						>
							<PlusIcon data-icon="inline-start" />
							New design
						</Button>
						{workspace ? (
							<Button
								size="xs"
								variant="ghost"
								onClick={() => {
									setPickerOpen(false);
									onCloseWorkspace();
								}}
							>
								Close
							</Button>
						) : null}
					</div>
				</PopoverContent>
			</Popover>

			{/* + Add / Load Menu */}
			<DropdownMenu>
				<DropdownMenuTrigger
					render={<Button variant="ghost" size="icon-xs" data-action="design-add" aria-label="New design, load file, or open folder" />}
				>
					<PlusIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-fit min-w-60 max-w-80">
					{workspace ? (
						<>
							<DropdownMenuGroup>
								<DropdownMenuLabel className="truncate">Add to {workspace.name}</DropdownMenuLabel>
								{FRAME_PRESETS.map((p) => (
									<DropdownMenuItem key={p.preset} className="whitespace-nowrap" onClick={() => onAddFrame(p.preset)}>
										<FilePlus2Icon />
										{p.addLabel}
									</DropdownMenuItem>
								))}
								<DropdownMenuItem className="whitespace-nowrap" onClick={() => onTriggerFilePicker("current")}>
									<UploadIcon />
									Load file (HTML or image)…
								</DropdownMenuItem>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
						</>
					) : null}
					<DropdownMenuGroup>
						<DropdownMenuLabel>New in this session</DropdownMenuLabel>
						{FRAME_PRESETS.map((p) => (
							<DropdownMenuItem key={p.preset} className="whitespace-nowrap" onClick={() => onCreateWorkspace(p.preset, "session")}>
								<FilePlus2Icon />
								{p.newLabel}
							</DropdownMenuItem>
						))}
						<DropdownMenuSeparator />
						<DropdownMenuItem className="whitespace-nowrap" onClick={() => onTriggerFilePicker("new", "session")}>
							<UploadIcon />
							{workspace ? "Load file as new workspace…" : "Load file (HTML or image)…"}
						</DropdownMenuItem>
						<DropdownMenuItem className="whitespace-nowrap" onClick={() => onOpenFolder("session")}>
							<FolderOpenIcon />
							Open folder…
						</DropdownMenuItem>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger className="whitespace-nowrap">
								<PlusIcon />
								New for {agentName(agent)} (all sessions)
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="w-fit min-w-56">
								<DropdownMenuGroup>
									{FRAME_PRESETS.map((p) => (
										<DropdownMenuItem key={p.preset} className="whitespace-nowrap" onClick={() => onCreateWorkspace(p.preset, "agent")}>
											<FilePlus2Icon />
											{p.newLabel}
										</DropdownMenuItem>
									))}
									<DropdownMenuSeparator />
									<DropdownMenuItem className="whitespace-nowrap" onClick={() => onTriggerFilePicker("new", "agent")}>
										<UploadIcon />
										Load file (HTML or image)…
									</DropdownMenuItem>
									<DropdownMenuItem className="whitespace-nowrap" onClick={() => onOpenFolder("agent")}>
										<FolderOpenIcon />
										Open folder…
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>

			{workspace ? (
				<>
					{/* Workspace actions menu */}
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button variant="ghost" size="icon-xs" data-action="design-workspace-menu" aria-label="Workspace actions" />}
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="w-fit min-w-56">
							<DropdownMenuGroup>
								<DropdownMenuItem className="whitespace-nowrap" onClick={onRenameWorkspace}>
									<PencilIcon />
									Rename workspace…
								</DropdownMenuItem>
								<DropdownMenuItem
									className="whitespace-nowrap"
									data-action="design-move-scope"
									onClick={() => onMoveWorkspaceScope(workspaceScope === "session" ? "agent" : "session")}
								>
									<ArrowLeftRightIcon />
									{workspaceScope === "session" ? `Move to ${agentName(agent)} (all sessions)` : "Move to this session"}
								</DropdownMenuItem>
								<DropdownMenuSeparator />
								<DropdownMenuItem className="whitespace-nowrap" onClick={onRefreshWorkspace}>
									<RotateCwIcon />
									Refresh
								</DropdownMenuItem>
								<DropdownMenuItem className="whitespace-nowrap" onClick={onFitAll}>
									<Maximize2Icon />
									Fit all frames
								</DropdownMenuItem>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<DropdownMenuItem variant="destructive" className="whitespace-nowrap" onClick={onDeleteWorkspace}>
									<Trash2Icon />
									Delete workspace…
								</DropdownMenuItem>
							</DropdownMenuGroup>
						</DropdownMenuContent>
					</DropdownMenu>

					<Separator orientation="vertical" className="hidden h-4 data-vertical:self-center @2xl:block" />

					{/* Tool Mode */}
					<Tabs data-slot="design-mode" data-mode={mode} value={mode} onValueChange={(v) => onModeChange(v as ToolMode)}>
						<TabsList aria-label="Canvas mode">
							<HoverTooltip>
								<TooltipTrigger render={<TabsTrigger value="select" aria-label="Select & Edit" className="min-w-7 px-1.5 [&_svg:not([class*='size-'])]:size-3.5" />}>
									<MousePointer2Icon />
								</TooltipTrigger>
								<TooltipContent>Select & edit — click elements to style, double-click text</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger render={<TabsTrigger value="annotate" aria-label="Annotate" className="min-w-7 px-1.5 [&_svg:not([class*='size-'])]:size-3.5" />}>
									<MessageSquarePlusIcon />
								</TooltipTrigger>
								<TooltipContent>Annotate — click anywhere to pin feedback for the agent</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger render={<TabsTrigger value="preview" aria-label="Interactive Preview" className="min-w-7 px-1.5 [&_svg:not([class*='size-'])]:size-3.5" />}>
									<EyeIcon />
								</TooltipTrigger>
								<TooltipContent>Interactive preview — interact with the page (hides overlays & pins)</TooltipContent>
							</HoverTooltip>
						</TabsList>
					</Tabs>

					<div className="flex flex-1 basis-full items-center gap-1.5 @2xl:basis-auto">
					{/* Zoom Controls */}
					<ButtonGroup>
						<Button variant="ghost" size="icon-xs" aria-label="Zoom out" onClick={() => onZoomStep(-0.1)}>
							<ZoomOutIcon />
						</Button>
						<Button
							variant="ghost"
							size="xs"
							className="min-w-11"
							title="Fit all frames"
							onClick={onFitAll}
						>
							<span className="sr-only">Fit all frames</span>
							<span ref={zoomReadoutRef} className="font-mono">100%</span>
						</Button>
						<Button variant="ghost" size="icon-xs" aria-label="Zoom in" onClick={() => onZoomStep(0.1)}>
							<ZoomInIcon />
						</Button>
					</ButtonGroup>

					{/* Undo / Redo for focused HTML frame */}
					<ButtonGroup>
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Undo" disabled={!canUndo} onClick={onUndo} />}><Undo2Icon /></TooltipTrigger>
							<TooltipContent>Undo edit</TooltipContent>
						</HoverTooltip>
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Redo" disabled={!canRedo} onClick={onRedo} />}><Redo2Icon /></TooltipTrigger>
							<TooltipContent>Redo edit</TooltipContent>
						</HoverTooltip>
					</ButtonGroup>

					<div role="status" className="flex min-w-0 flex-1 justify-end gap-1.5">
						{saving ? <Badge variant="secondary" className="max-w-full"><span className="truncate">Saving…</span></Badge> : null}
						{exporting ? <Badge variant="secondary" className="max-w-full shrink"><span className="truncate">Exporting {exporting}…</span></Badge> : null}
					</div>

					{pinCount ? (
						<Button variant="secondary" size="xs" onClick={onOpenNotes}>
							<MessageSquarePlusIcon data-icon="inline-start" />
							{pinCount} {pinCount === 1 ? "pin" : "pins"}
						</Button>
					) : null}

					{activeFrame?.kind === "html" ? (
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<Button
										variant="ghost"
										size="icon-xs"
										data-action="design-export"
										title={`Export ${activeFrame.label || activeFrame.file} (PDF, PNG, HTML)`}
										aria-label={`Export ${activeFrame.label || activeFrame.file}`}
										disabled={Boolean(exporting)}
									/>
								}
							>
								{exporting ? <Spinner /> : <DownloadIcon />}
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="w-fit min-w-52 max-w-[min(20rem,var(--available-width))]">
								<DropdownMenuGroup>
									<DropdownMenuLabel className="wrap-anywhere">Export {activeFrame.label || activeFrame.file}</DropdownMenuLabel>
									<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(activeFrame.file, "pdf")}>
										<FileTextIcon />
										Export PDF
									</DropdownMenuItem>
									<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(activeFrame.file, "png", 2)}>
										<ImageIcon />
										Export PNG (2×)
									</DropdownMenuItem>
									<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(activeFrame.file, "png", 1)}>
										<ImageIcon />
										Export PNG (1×)
									</DropdownMenuItem>
									<DropdownMenuItem className="whitespace-nowrap" onClick={() => onExportHtml(activeFrame.file)}>
										<DownloadIcon />
										Export standalone HTML
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					) : null}

					{fullscreenButton}
					{activeFrame ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										aria-expanded={inspectorOpen}
										variant={inspectorOpen ? "secondary" : "ghost"}
										size="icon-xs"
										aria-label="Toggle Inspector"
										onClick={onToggleInspector}
									/>
								}
							>
								{inspectorWide ? <PanelRightIcon /> : <PanelBottomIcon />}
							</TooltipTrigger>
							<TooltipContent>{inspectorOpen ? "Hide Inspector" : "Show Inspector"}</TooltipContent>
						</HoverTooltip>
					) : null}
					</div>
				</>
			) : (
				<>
					<span className="min-w-0 flex-1" />
					{fullscreenButton}
				</>
			)}
		</div>
	);
});
