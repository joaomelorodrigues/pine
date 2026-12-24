import { ChevronDownIcon, ChevronRightIcon, FolderIcon, PlusIcon, StarIcon } from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { SidebarGroup, SidebarMenu, SidebarMenuAction, SidebarMenuItem } from "@/components/ui/sidebar";
import { contextMenu } from "@/components/page-menu";
import { SectionColorPicker } from "@/components/section-color-picker";
import { StatusMark } from "@/components/status-mark";
import { bridge } from "../bridge.ts";
import { SHOW_IN } from "../FileActions.tsx";
import { type FolderView, type Project, projectEntries, projectKey, sectionStanding } from "../lenses.ts";
import { store } from "../model.ts";
import { sectionTintStyle } from "../section-colors.ts";
import { baseName, plural, tilde } from "../text.ts";
import { agentEntries, oneAgent, StartWith } from "./add-menu.tsx";
import { endDrag, startDrag } from "./drag.ts";
import { FolderGitChip, gitTitle } from "./git.tsx";
import { agentRail, EntryRows, PAIR_ROOM, ROW_ACTION, RowMore, rowSlot, treeRail, useSidebarLayout, WideSlot, ZoneAppearance, ZoneId } from "./rows.tsx";
import { FoldLine, LensSection } from "./section.tsx";
import { agentName } from "../agent-names.ts";

/**
 * A folder in the list by folder, drawn as an agent's line is in the list by agent: the line folds what is under it
 * (its conversations, including those running in a worktree of the repository) and is the folder itself: its name (the
 * owner's, where they gave it one) and where it lies, what its conversations call for, and its own buttons (a new
 * conversation in it — with an "As worktree" option for git repositories — and More). Its right click and More are
 * the folder's menu.
 */
export function ProjectLine({ project, sectionKey, agent, children }: { project: Project; sectionKey?: string; agent?: string; children?: ReactNode }) {
	const s = store;
	const layout = useSidebarLayout();
	const wide = useContext(WideSlot);
	const pinKey = projectKey(project.folder);
	const key = sectionKey ?? pinKey;
	const searching = s.isSearching();
	const open = searching || s.sectionOpen(key);
	const own = baseName(project.folder);
	const name = s.projectName(project.folder);
	const pinned = s.lensPins.has(pinKey);
	// Where it lies: the folders above it; under a name of the owner's, the whole path, since the name no longer says the last part.
	const within = name === own ? tilde(project.folder).slice(0, -own.length).replace(/\/+$/, "") : tilde(project.folder);
	const mark = sectionStanding(s.entriesStanding(projectEntries(project)), open);
	const Icon = pinned ? StarIcon : FolderIcon;
	const iconClass = pinned ? "size-3! fill-current stroke-none text-warn" : "text-sidebar-section";
	const isRepo = project.entries.some((e) => e.c.repo || e.c.worktree);
	const git = s.folderGit(project.folder);
	const gitSummary = git ? gitTitle(git, "folder") : "";
	const zoneId = useContext(ZoneId);
	const zoneKind = useContext(ZoneAppearance);
	const movable = project.entries.some((e) => !e.c.session.includes("~"));
	const showAgent = !agent && s.rowShowsAgent("all", zoneId);
	// Keep the Git rail aligned with mixed-agent rows when the two actions already fit.
	const pad = showAgent
		? `${PAIR_ROOM} @[190px]/row:pr-16!`
		: `${PAIR_ROOM} @[190px]/row:group-has-data-[sidebar=menu-action]/menu-item:pr-10`;
	const [coloring, setColoring] = useState(false);
	const color = s.sectionColor(pinKey);
	const draftZone = zoneId && zoneId !== "archive" ? zoneId : undefined;
	const fresh = (who: string) => s.openDraft({ agent: who, folder: project.folder, worktree: false, ...(draftZone ? { zone: draftZone } : {}) });
	const inWorktree = (who: string) => s.openDraft({ agent: who, folder: project.folder, worktree: true, ...(draftZone ? { zone: draftZone } : {}) });
	const start = (who: string) => s.openDraft({ agent: who, folder: project.folder, ...(draftZone ? { zone: draftZone } : {}) });
	const menu = async (where?: { x: number; y: number }) => {
		const who = agent ?? oneAgent()?.id;
		const showIn = SHOW_IN[s.platform] ?? SHOW_IN.darwin;
		const picked = await contextMenu(
			[
				{ id: who ? `new:${who}` : "new", label: `New Conversation in ${name}`, ...(who ? {} : { items: agentEntries("new:") }) },
				...(isRepo ? [{ id: who ? `worktree:${who}` : "worktree", label: "New Worktree", ...(who ? {} : { items: agentEntries("worktree:") }) }] : []),
				{ id: "sep-copy", label: "", separator: true },
				{ id: "copy-path", label: "Copy Path" },
				...(git?.branch ? [{ id: "copy-branch", label: "Copy Branch" }] : []),
				...(!s.remote ? [{ id: "reveal", label: showIn }] : []),
				{ id: "sep", label: "", separator: true },
				{ id: "rename", label: "Rename…" },
				...(name === own ? [] : [{ id: "own-name", label: `Call It ${own} Again` }]),
				{ id: "color", label: "Color…" },
				{ id: "pin", label: pinned ? "Unpin" : "Pin" },
			],
			where,
		);
		if (picked?.startsWith("new:")) await fresh(picked.slice(4));
		if (picked?.startsWith("worktree:")) await inWorktree(picked.slice(9));
		if (picked === "copy-path") await s.copyText(project.folder, "Copied the path.");
		if (picked === "copy-branch" && git?.branch) await s.copyText(git.branch, `Copied ${git.branch}.`);
		if (picked === "reveal") void bridge.reveal(project.folder);
		if (picked === "rename") await s.renameProject(project.folder);
		if (picked === "own-name") s.nameProject(project.folder);
		if (picked === "color") setColoring(true);
		if (picked === "pin") s.toggleLensPin(pinKey);
	};
	return (
		<Collapsible
			open={open}
			onOpenChange={() => !searching && s.toggleSection(key)}
			render={
				<div
					data-slot="project"
					data-section={key}
					data-folder={project.folder}
					data-state={open ? "open" : "closed"}
					data-pinned={pinned || undefined}
					data-section-tinted={color ? "" : undefined}
					style={sectionTintStyle(color)}
					className="flex flex-col"
				/>
			}
		>
			<SidebarMenu>
				<SidebarMenuItem
					className="@container/row"
					onContextMenu={(e) => (e.preventDefault(), void menu())}
					draggable={movable}
					onDragStart={movable ? (e) => {
						if (!e.currentTarget.contains(e.target as Node)) return;
						if (e.target instanceof Element && e.target.closest("[data-project-action]")) return e.preventDefault();
						startDrag(e, s.draggedEntries(project.entries), name, name, zoneKind || undefined, { kind: "folder", folder: project.folder, name });
					} : undefined}
					onDragEnd={endDrag}
				>
					<SectionColorPicker label={name} color={color} open={coloring} onOpenChange={setColoring} onChange={(next) => s.setSectionColor(pinKey, next)} trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />} />
					{/* Room for its buttons with the pointer or the keyboard on the line, aligned to the conversation rows' right rail. */}
					<FoldLine data-slot="project-line" className={pad} title={`${project.folder}: ${plural(project.count, "conversation")}${gitSummary ? ` · ${gitSummary}` : ""}`}>
						<span data-slot="row-slot" className={rowSlot(wide)}>
							{searching ? <Icon className={iconClass} /> : open ? (
								<>
									<Icon className={cn(iconClass, "group-hover/menu-button:hidden group-focus-visible/menu-button:hidden")} />
									<ChevronDownIcon className="hidden text-faint group-hover/menu-button:block group-focus-visible/menu-button:block" />
								</>
							) : (
								<ChevronRightIcon className="text-faint" />
							)}
						</span>
						<span className="flex min-w-0 flex-1 items-center gap-2">
							<span data-slot="project-name" className={cn("min-w-0 truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground", git?.branch ? "flex-1" : "flex-initial")}>{name}</span>
							{git?.branch ? (
								<FolderGitChip git={git} onOpenPr={(url) => void bridge.open(url)} />
							) : within ? (
								<span className="min-w-0 flex-1 truncate text-xs text-sidebar-section/70">{within}</span>
							) : null}
						</span>
						{mark ? <StatusMark standing={mark} /> : null}
					</FoldLine>
					<RowMore paired title={name} tip={`Rename ${name}, pin it and more`} data-project-action="more" onMenu={menu} />
					<StartWith
						agent={agent}
						render={<SidebarMenuAction className={ROW_ACTION} data-project-action="new" aria-label={`New conversation in ${name}`} />}
						label={`New conversation in ${name} with`}
						tooltip={(who) => (who ? `New conversation in ${name}, with ${agentName(who)}` : `New conversation in ${name}: pick the agent`)}
						onPick={(who) => void start(who)}
					>
						<PlusIcon />
					</StartWith>
				</SidebarMenuItem>
			</SidebarMenu>
			<CollapsibleContent data-rail={layout !== "flush" || undefined} className={cn("flex flex-col", wide ? agentRail(layout, false, false, Boolean(children)) : treeRail(layout, false, Boolean(children)))}>
				{children ?? (project.entries.length ? <EntryRows label={`Conversations in ${name}`} entries={project.entries} showAgent={showAgent} /> : null)}
			</CollapsibleContent>
		</Collapsible>
	);
}

/** The list by folder: every folder with its conversations and worktrees, pinned ones first, then what works in no folder. */
export function FolderSections({ view }: { view: FolderView }) {
	const s = store;
	const list = useRef<HTMLDivElement>(null);
	const reveal = s.pendingProjectReveal;
	useEffect(() => {
		if (!reveal) return;
		const folder = s.consumeProjectReveal();
		if (folder) list.current?.querySelector(`[data-folder="${CSS.escape(folder)}"]`)?.scrollIntoView({ block: "nearest" });
	}, [reveal, s]);
	return (
		<div ref={list} className="flex flex-col">
			{view.projects.length ? <SidebarGroup data-slot="lens-section" data-section="folders" className="gap-2 pt-0">{view.projects.map((p) => <ProjectLine key={p.folder} project={p} />)}</SidebarGroup> : null}
			{view.loose.length ? (
				<LensSection name="no-folder" label={view.projects.length ? "No folder" : undefined} standing={s.entriesStanding(view.loose)}>
					<EntryRows label={view.projects.length ? "Conversations that work in no folder" : "Conversations"} entries={view.loose} />
				</LensSection>
			) : null}
		</div>
	);
}
