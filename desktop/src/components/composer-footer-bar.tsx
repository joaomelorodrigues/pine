import { ChevronDownIcon, ClipboardListIcon, CopyIcon, ExternalLinkIcon, FolderIcon, FolderOpenIcon, GitBranchIcon, GitBranchPlusIcon, GitCommitHorizontalIcon, GitForkIcon, GitMergeIcon, HomeIcon, type LucideIcon, RotateCcwIcon, RotateCwIcon, ShieldCheckIcon, ShieldIcon, SquareTerminalIcon, TargetIcon, Trash2Icon, UsersIcon, XIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { cn } from "cn";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { FooterTooltip, ModelEffortPicker } from "@/components/model-effort-picker";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { api, type WorktreeInfo } from "../api.ts";
import { bridge } from "../bridge.ts";
import { SHOW_IN } from "../FileActions.tsx";
import { type DraftLoop, store, type Tab, useModel, useSignal } from "../model.ts";
import { baseName, MODES, tilde } from "../text.ts";
import { type WorktreeAction, worktreeActions, worktreeSafeToDiscard, worktreeSummary } from "../worktree-actions.ts";

const BRANCH_LIST_CLASS = cn(SCROLL_LIST_CLASS, "flex min-h-0 flex-col");

const MODE_SHORT: Record<string, string> = {
	auto: "Works freely; asks before risky actions.",
	safe: "Sandboxed; asks before touching outside.",
	plan: "Read-only planning; makes no changes.",
	manual: "Sandboxed; asks before every action.",
	bypass: "No sandbox and no approval prompts.",
};

/** Presentational Alert strip for Goal / Swarm / Board task drafts, uniform with Goal/Swarm status Alerts. */
export function DraftLoopStripView({
	loop,
	agent,
	onLoop,
	onDismiss,
}: {
	loop: DraftLoop;
	agent: string;
	onLoop: (next: DraftLoop) => void;
	onDismiss: () => void;
}) {
	const Icon = loop === "goal" ? TargetIcon : loop === "swarm" ? UsersIcon : ClipboardListIcon;
	const title = loop === "goal" ? "Goal" : loop === "swarm" ? "Swarm" : "Board task";
	const about =
		loop === "goal"
			? "Works across rounds until a judge confirms the goal is met"
			: loop === "swarm"
				? "Splits the job across sub-agents on a board and verifies the result"
				: `Posts the first task on ${agent}'s main board and opens it`;
	return (
		<div className="@container/loop">
			<Alert
				data-slot="draft-loop-strip"
				data-loop={loop}
				className="has-[>svg]:grid-cols-[auto_1fr_auto] has-data-[slot=alert-action]:pr-2.5 @max-lg/loop:has-[>svg]:grid-cols-[auto_1fr]"
			>
				<Icon />
				<AlertTitle>{title}</AlertTitle>
				<AlertDescription className="col-start-2 wrap-anywhere">{about}</AlertDescription>
				<AlertAction className="static col-start-3 row-span-2 row-start-1 flex items-center gap-1 self-center @max-lg/loop:col-span-full @max-lg/loop:col-start-1 @max-lg/loop:row-span-1 @max-lg/loop:row-start-3 @max-lg/loop:pt-1 @max-lg/loop:justify-between">
					<ToggleGroup
						size="sm"
						spacing={0}
						variant="outline"
						value={[loop]}
						onValueChange={(next) => {
							const picked = next[0];
							if (picked === "goal" || picked === "swarm" || picked === "board-task") onLoop(picked);
						}}
						aria-label="Work mode"
					>
						<ToggleGroupItem value="goal">Goal</ToggleGroupItem>
						<ToggleGroupItem value="swarm">Swarm</ToggleGroupItem>
						<ToggleGroupItem value="board-task">Board task</ToggleGroupItem>
					</ToggleGroup>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="dismiss-loop" aria-label="Revert to plain conversation" onClick={onDismiss} />}>
							<XIcon />
						</TooltipTrigger>
						<TooltipContent>Revert to plain conversation</TooltipContent>
					</HoverTooltip>
				</AlertAction>
			</Alert>
		</div>
	);
}

/** Stock Alert mode strip directly above the composer for Goal / Swarm / Board task drafts. */
export function DraftLoopStrip({ tab }: { tab: Tab }) {
	useModel(tab);
	const loop = tab.draftSetup?.loop;
	if (!loop) return null;
	return (
		<DraftLoopStripView
			loop={loop}
			agent={tab.agent}
			onLoop={(next) => store.setDraftLoop(tab, next)}
			onDismiss={() => store.setDraftLoop(tab, undefined)}
		/>
	);
}

/**
 * Permanent borderless footer bar below the composer. Stays in the exact same position from draft
 * through active conversation so nothing jumps after the first prompt:
 * - Left: Folder (`Agent workspace` default, known Pine folders, `Browse…`) and Git checkout mode
 *   (`Local` / `Worktree · <base>` popover in draft, or active repo/worktree menu).
 * - Right: Model + Reasoning popover and Security Mode menu.
 */
export function ComposerFooterBar({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);
	const draft = tab.draftSetup;
	const isDraft = draft !== undefined;
	const isPeer = tab.kind === "peer-chat";
	const info = s.sidebarAgent(tab.agent);
	const folder = isDraft ? draft.folder : tab.folder;
	const repo = isDraft ? draft.repo : tab.repo;

	if (isDraft && draft.loop === "board-task") {
		return (
			<Item size="xs" data-slot="composer-footer-bar" data-state="draft" className="min-h-6 flex-nowrap px-2 py-0">
				<ItemMedia variant="icon" className="text-muted-foreground">
					<ClipboardListIcon />
				</ItemMedia>
				<ItemContent className="min-w-0">
					<ItemDescription className="line-clamp-none wrap-anywhere">{`Posts to ${tab.agent}'s main board · switch agent above or pick Goal / Swarm`}</ItemDescription>
				</ItemContent>
			</Item>
		);
	}

	// Single-row `@container/footer` progressive disclosure so controls never wrap into staggered rows,
	// overlap, or collapse labels into 1-letter slivers at any pane width:
	//   >= @xl (576px): Folder + Checkout (kind · branch) + Model + Reasoning + Mode
	//   @lg (512px):    Checkout hides branch suffix (keeps Worktree / Local)
	//   @md (448px):    Checkout -> 24px icon-only
	//   @sm (384px):    Mode -> 24px icon-only, Model hides Reasoning
	//   < @sm (384px):  Folder -> 24px icon-only (Model name stays readable down to 240px)
	//   < 240px:        Model -> 24px icon-only
	return (
		<div data-slot="composer-footer-bar" data-state={isDraft ? "draft" : "active"} className="@container/footer w-full min-w-0">
			<div className="flex h-6 w-full min-w-0 items-center gap-1 px-1 text-muted-foreground">
				<FolderMenu tab={tab} folder={folder} isDraft={isDraft} />
				{isDraft ? (
					draft.probing ? (
						<Skeleton data-control="checkout-loading" className="h-6 w-28 shrink-0 @max-xl/footer:w-20 @max-lg/footer:w-6" />
					) : repo ? (
						<DraftCheckoutPopover tab={tab} />
					) : null
				) : tab.worktree || (folder && repo) ? (
					<ActiveRepoMenu tab={tab} branch={s.branchOf(tab)} />
				) : null}
				<div aria-hidden="true" className="min-w-0 flex-1" />
				<ModelEffortPicker
					agent={tab.agent}
					model={s.modelOf(tab)}
					defaultModel={info?.model}
					modelOverride={Boolean(tab.model)}
					modelProblem={s.modelProblemOf(tab)}
					thinking={s.thinkingOf(tab)}
					defaultThinking={info?.thinking}
					thinkingOverride={Boolean(tab.reasoning)}
					disabled={isPeer}
					disabledTip={isPeer ? `Model: ${s.modelOf(tab) ?? "remote"} · Reasoning: ${s.thinkingOf(tab)} · Controlled by ${tab.peerName ?? "peer"}` : undefined}
					loadModels={() => s.attempt(() => api.models())}
					loadAllModels={() => s.attempt(async () => {
						const [models, providers] = await Promise.all([api.models({ all: true }), api.providers()]);
						return { models, providers };
					})}
					onPickModel={(next) => void s.setSessionModel(tab, next, { quiet: true })}
					onPickThinking={(level) => void s.setReasoning(tab, level, { quiet: true })}
					onConnectModel={() => void s.connectModel()}
					onManageProvider={(provider) => s.openProviderSettings(provider)}
					align="end"
				/>
				<ModePicker tab={tab} />
			</div>
		</div>
	);
}

/** Shared ghost xs trigger + HoverTooltip disabled while its menu/popover is open. */
function FooterTrigger({
	Trigger,
	open,
	icon: Icon,
	label,
	detail,
	detailClass,
	collapseClass,
	tip,
	variant = "ghost",
	className,
	...props
}: {
	Trigger: typeof DropdownMenuTrigger | typeof PopoverTrigger;
	open: boolean;
	icon: LucideIcon;
	label: ReactNode;
	detail?: ReactNode;
	detailClass?: string;
	collapseClass?: string;
	tip: ReactNode;
	variant?: "ghost" | "destructive";
	className?: string;
} & Omit<ComponentProps<typeof Button>, "variant" | "size" | "children">) {
	return (
		<FooterTooltip menuOpen={open} tip={tip}>
			<TooltipTrigger render={<Trigger render={<Button variant={variant} size="xs" className={cn(variant === "ghost" && "text-muted-foreground hover:text-foreground", className)} {...props} />} />}>
				<Icon data-icon="inline-start" />
				<span className={cn("min-w-0 truncate", collapseClass)}>
					{label}
					{detail ? <span className={detailClass}>{detail}</span> : null}
				</span>
				<ChevronDownIcon data-icon="inline-end" className={collapseClass} />
			</TooltipTrigger>
		</FooterTooltip>
	);
}

function ModePicker({ tab }: { tab: Tab }) {
	const s = store;
	const [open, setOpen] = useState(false);
	const isPeer = tab.kind === "peer-chat";
	const mode = s.modeOf(tab);
	const defaultMode = s.sidebarAgent(tab.agent)?.mode ?? "auto";
	const paused = s.bypassPaused(tab);
	const tainted = s.taints.get(`${tab.agent}:${tab.session}`);
	const untrusted = tab.session.endsWith("~u");
	const label = MODES.find((m) => m.value === mode)?.label ?? mode;
	const danger = mode === "bypass" && !paused;

	if (isPeer) {
		const peer = s.peersStatus?.peers.find((p) => p.name === tab.peerName);
		const trustLabel = peer?.trust === "owner" ? "Full trust" : "Sandbox (~u)";
		return (
			<FooterTooltip menuOpen={false} tip={`Mode: ${label} · Controlled by ${tab.peerName ?? "peer"} (${trustLabel})`}>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="xs"
							disabled
							data-control="mode"
							data-value={mode}
							className="shrink-0 text-muted-foreground hover:bg-transparent! hover:text-muted-foreground! disabled:pointer-events-auto disabled:cursor-default @max-md/footer:size-6 @max-md/footer:px-0!"
							aria-label={`Mode: ${mode} (read-only)`}
						/>
					}
				>
					<ShieldIcon data-icon="inline-start" />
					<span className="min-w-0 truncate @max-md/footer:hidden">{label}</span>
				</TooltipTrigger>
			</FooterTooltip>
		);
	}

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<FooterTrigger
				Trigger={DropdownMenuTrigger}
				open={open}
				icon={ShieldIcon}
				variant={danger ? "destructive" : "ghost"}
				data-control="mode"
				data-value={mode}
				className="shrink-0 @max-md/footer:size-6 @max-md/footer:px-0!"
				collapseClass="@max-md/footer:hidden"
				label={`${label}${paused ? " (paused)" : ""}`}
				aria-label={`Mode: ${mode}${paused ? " (paused)" : ""}, how much this agent does without asking`}
				tip={`Mode: ${label}${paused ? " (paused)" : ""}${tab.mode ? ` (for this conversation; ${tab.agent}'s default is ${defaultMode})` : ""}, how much this agent does without asking`}
			/>
			<DropdownMenuContent side="top" align="end" className="w-76">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Security mode</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={mode} onValueChange={(next: string) => void s.setMode(tab, next)}>
						{MODES.map((m) => (
							<DropdownMenuRadioItem key={m.value} value={m.value} closeOnClick className="items-start">
								<Item size="xs">
									<ItemContent>
										<ItemTitle>
											<span className={cn(m.value === "bypass" && "text-destructive")}>{m.label}</span>
											{m.value === defaultMode ? <span className="text-xs font-normal text-muted-foreground">default</span> : null}
										</ItemTitle>
										<ItemDescription className="line-clamp-none">{MODE_SHORT[m.value] ?? m.about}</ItemDescription>
									</ItemContent>
								</Item>
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
				{tainted && !untrusted ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem data-action="untaint" onClick={() => void s.untaint(tab.agent, tab.session)}>
								<Item size="xs" className="min-w-0 flex-1">
									<ItemMedia variant="icon">
										<ShieldCheckIcon />
									</ItemMedia>
									<ItemContent>
										<ItemTitle>Trust thread</ItemTitle>
										<ItemDescription className="line-clamp-none">Clear the outside-content mark ({tainted})</ItemDescription>
									</ItemContent>
								</Item>
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
				{tab.mode ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem data-action="reset-mode" onClick={() => void s.setMode(tab, null)}>
								<RotateCcwIcon />
								Reset to {tab.agent}&apos;s default
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function FolderMenu({ tab, folder, isDraft }: { tab: Tab; folder?: string; isDraft: boolean }) {
	const s = store;
	const [open, setOpen] = useState(false);
	const isPeer = tab.kind === "peer-chat";
	const known = s.knownFolders();
	const suggested = (tab.nudge?.candidates ?? [])
		.map((c) => c.repo)
		.filter((dir, i, arr) => Boolean(dir) && arr.indexOf(dir) === i && !known.includes(dir));
	const folders = [...suggested, ...known];
	const showIn = SHOW_IN[s.platform] ?? SHOW_IN.darwin;
	const locked = isPeer || (!isDraft && (Boolean(tab.worktree) || tab.busy));
	useSignal("open-folder-menu", () => {
		if (s.active === tab && !locked) setOpen(true);
	});
	const browse = async () => {
		const picked = s.remote
			? await s.pick({ title: `Folder on ${s.remote}`, items: [], free: true, placeholder: folder || `/path/on/${s.remote}` })
			: await s.chooseFolder(`Folder for ${tab.agent}`);
		if (picked?.trim()) void s.setFolder(tab, picked.trim());
	};

	if (isPeer) {
		const label = `${tab.peerName ?? "peer"} workspace`;
		return (
			<FooterTooltip menuOpen={false} tip={`Runs in ${tab.agent}'s workspace on ${tab.peerName ?? "peer"} (remote)`}>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="xs"
							disabled
							data-control="folder"
							className="min-w-0 shrink max-w-44 text-muted-foreground hover:bg-transparent! hover:text-muted-foreground! disabled:pointer-events-auto disabled:cursor-default @max-sm/footer:size-6 @max-sm/footer:shrink-0 @max-sm/footer:px-0!"
							aria-label={`Folder: ${label} (read-only)`}
						/>
					}
				>
					<FolderIcon data-icon="inline-start" />
					<span className="min-w-0 truncate @max-sm/footer:hidden">{label}</span>
				</TooltipTrigger>
			</FooterTooltip>
		);
	}

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<FooterTrigger
				Trigger={DropdownMenuTrigger}
				open={open}
				icon={FolderIcon}
				data-control="folder"
				className="min-w-0 shrink max-w-44 @max-sm/footer:size-6 @max-sm/footer:shrink-0 @max-sm/footer:px-0!"
				collapseClass="@max-sm/footer:hidden"
				label={folder ? baseName(folder) : "Agent workspace"}
				aria-label={folder ? `Folder: ${folder}` : "Folder: Agent workspace"}
				tip={folder ? `Works in ${tilde(folder)}` : `${tab.agent}'s own workspace (optional — click to attach a folder)`}
			/>
			<DropdownMenuContent side="top" align="start" className="w-72">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Folder</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={folder ?? "__workspace__"} onValueChange={(next: string) => void s.setFolder(tab, next === "__workspace__" ? null : next)}>
						<DropdownMenuRadioItem value="__workspace__" data-folder-option="workspace" disabled={locked} closeOnClick>
							<HomeIcon />
							<span className="min-w-0 flex-1 truncate">Agent workspace</span>
							<span className="shrink-0 text-xs text-muted-foreground">default</span>
						</DropdownMenuRadioItem>
						{folders.map((dir) => (
							<DropdownMenuRadioItem key={dir} value={dir} disabled={locked} closeOnClick title={tilde(dir)}>
								<FolderIcon />
								<span className="min-w-0 flex-1 truncate">{baseName(dir)}</span>
								<span className="max-w-28 shrink-0 truncate text-xs text-muted-foreground">{tilde(dir)}</span>
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuGroup>
					<DropdownMenuItem data-folder-option="browse" disabled={locked} onClick={() => void browse()}>
						<FolderOpenIcon />
						{s.remote ? `Enter path on ${s.remote}…` : "Browse…"}
					</DropdownMenuItem>
				</DropdownMenuGroup>
				{folder ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<CopyMenuItem action="copy-path" label="Copy path" value={folder} display={tilde(folder)} onCopy={() => void s.copyText(folder, "Copied the path.")} />
							{!isDraft && !s.remote ? (
								<DropdownMenuItem data-folder-option="reveal" onClick={() => void bridge.reveal(folder)}>
									<ExternalLinkIcon />
									{showIn}
								</DropdownMenuItem>
							) : null}
							{!isDraft ? (
								<DropdownMenuItem data-action="terminal" onClick={() => void s.command("code-terminal")}>
									<SquareTerminalIcon />
									Open terminal
								</DropdownMenuItem>
							) : null}
						</DropdownMenuGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Unified draft checkout popover — twin of ModelEffortPicker: searchable `Branch from` list + `Local`/`Worktree` ToggleGroup. */
function DraftCheckoutPopover({ tab }: { tab: Tab }) {
	const s = store;
	const draft = tab.draftSetup!;
	const [open, setOpen] = useState(false);
	const touch = useMediaQuery("(pointer: coarse)");
	const find = useRef<HTMLInputElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const baseLabel = draft.base ?? draft.head;
	const kind = draft.worktree ? "Worktree" : "Local";
	const detail = baseLabel ? ` · ${baseLabel}` : undefined;
	const fullLabel = `${kind}${detail ?? ""}`;
	const branchList = draft.branches.length ? draft.branches : baseLabel ? [baseLabel] : [];
	const selectedBranch = draft.base ?? draft.head;

	return (
		<Popover modal open={open} onOpenChange={setOpen}>
			<FooterTrigger
				Trigger={PopoverTrigger}
				open={open}
				icon={draft.worktree ? GitForkIcon : GitBranchIcon}
				data-control="checkout"
				data-mode={draft.worktree ? "worktree" : "local"}
				className="min-w-0 shrink max-w-56 @max-lg/footer:size-6 @max-lg/footer:shrink-0 @max-lg/footer:px-0!"
				collapseClass="@max-lg/footer:hidden"
				label={kind}
				detail={detail}
				detailClass="@max-xl/footer:hidden"
				aria-label={`Checkout: ${fullLabel}`}
				tip={draft.worktree ? `Creates a Git worktree branched from ${baseLabel ?? "HEAD"} when you send` : "Works directly in the repository checkout"}
			/>
			<PopoverContent ref={popup} side="top" align="start" initialFocus={touch ? popup : find} className="max-h-(--available-height) w-76 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0">
				{branchList.length ? (
					<>
						<Command loop className="h-auto min-h-28">
							<CommandInput ref={find} placeholder="Filter branches…" aria-label="Filter branches" />
							<CommandList className="flex max-h-52 min-h-0 flex-col overflow-hidden *:flex *:min-h-0 *:flex-col">
								<CommandEmpty>No matching branch.</CommandEmpty>
								<ScrollArea className={BRANCH_LIST_CLASS}>
									<ScrollContent>
										<CommandGroup heading="Branch from">
											{branchList.map((b) => (
												<CommandItem
													key={b}
													value={b}
													data-control="base-branch"
													data-checked={b === selectedBranch}
													onSelect={() => {
														s.setDraftBase(tab, b);
														if (!draft.worktree) s.setDraftWorktree(tab, true);
													}}
												>
													<GitBranchIcon />
													<code className="min-w-0 flex-1 font-mono wrap-anywhere">{b}</code>
													{b === draft.head ? <span className="shrink-0 text-xs text-muted-foreground">current</span> : null}
												</CommandItem>
											))}
										</CommandGroup>
									</ScrollContent>
								</ScrollArea>
							</CommandList>
						</Command>
						<Separator />
					</>
				) : null}
				<div className="flex shrink-0 flex-col gap-1.5 p-2">
					<div className="flex items-baseline justify-between gap-2 px-2 py-0.5">
						<span className="text-xs font-medium text-muted-foreground">Checkout</span>
						<span className="truncate text-xs text-muted-foreground">{draft.worktree ? "Isolated worktree" : "Direct checkout"}</span>
					</div>
					<ToggleGroup
						aria-label="Git checkout mode"
						variant="outline"
						size="sm"
						spacing={0}
						className="w-full"
						value={[draft.worktree ? "worktree" : "local"]}
						onValueChange={(next) => {
							if (next[0] === "local") s.setDraftWorktree(tab, false);
							else if (next[0] === "worktree") s.setDraftWorktree(tab, true);
						}}
					>
						<ToggleGroupItem value="local" data-checkout-mode="local" className="min-w-0 flex-1">
							<GitBranchIcon />
							Local
						</ToggleGroupItem>
						<ToggleGroupItem value="worktree" data-checkout-mode="worktree" className="min-w-0 flex-1">
							<GitForkIcon />
							Worktree
						</ToggleGroupItem>
					</ToggleGroup>
				</div>
			</PopoverContent>
		</Popover>
	);
}

function ActiveRepoMenu({ tab, branch }: { tab: Tab; branch?: string }) {
	const s = store;
	const [open, setOpen] = useState(false);
	const wt = tab.worktree;
	const { info, loading, onOpenChange: syncWorktree } = useWorktreeInfo(wt, () => api.worktree(tab.agent, tab.session).then((r) => r.worktree));
	const shownBranch = wt?.branch ?? branch;
	const kind = wt ? "Worktree" : "Local";
	const detail = shownBranch ? ` · ${shownBranch}` : undefined;
	const fullLabel = `${kind}${detail ?? ""}`;
	const canMakeWorktree = !wt && Boolean(tab.folder && tab.repo) && !tab.session.endsWith("~u");

	const handleOpenChange = (next: boolean) => {
		setOpen(next);
		syncWorktree(next);
	};

	const heading = wt
		? `Worktree · ${info ? worktreeSummary(info) : `from ${wt.base}`}`
		: branch
			? `Local · on ${branch}`
			: "Local checkout";

	return (
		<DropdownMenu open={open} onOpenChange={handleOpenChange}>
			<FooterTrigger
				Trigger={DropdownMenuTrigger}
				open={open}
				icon={wt ? GitForkIcon : GitBranchIcon}
				data-control="checkout"
				data-mode={wt ? "worktree" : "local"}
				className="min-w-0 shrink max-w-56 @max-lg/footer:size-6 @max-lg/footer:shrink-0 @max-lg/footer:px-0!"
				collapseClass="@max-lg/footer:hidden"
				label={kind}
				detail={detail}
				detailClass="@max-xl/footer:hidden"
				aria-label={wt ? `Worktree: ${wt.branch}` : `Checkout: ${fullLabel}`}
				tip={wt ? `Worktree ${wt.branch} (branched from ${wt.base})` : "Working directly in the repository checkout"}
			/>
			<DropdownMenuContent side="top" align="start" className="w-72">
				<DropdownMenuGroup>
					<DropdownMenuLabel className="truncate">{heading}</DropdownMenuLabel>
					{shownBranch ? <CopyMenuItem action="copy-branch" label="Copy branch" value={shownBranch} onCopy={() => void s.copyText(shownBranch, `Copied ${shownBranch}.`)} /> : null}
					{wt?.repo && wt.repo !== (tab.folder ?? wt.path) ? (
						<CopyMenuItem action="copy-repo" label="Copy repository path" value={wt.repo} display={tilde(wt.repo)} onCopy={() => void s.copyText(wt.repo, "Copied the repository path.")} />
					) : null}
				</DropdownMenuGroup>
				{wt ? (
					<>
						<DropdownMenuSeparator />
						<WorktreeMenuItems
							info={info}
							loading={loading}
							onWorktreeAction={(w, action) => void s.runWorktreeAction(tab.agent, tab.session, w, action, tab)}
							onManageWorktree={() => void s.worktreeMenu(tab)}
						/>
					</>
				) : canMakeWorktree ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem data-action="make-worktree" disabled={tab.busy} onClick={() => void s.makeWorktree(tab)}>
								<GitBranchPlusIcon />
								Move into a worktree
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Inline worktree actions (merge, squash, update, commit, discard/keep) for the active repo menu. */
function WorktreeMenuItems({
	info,
	loading,
	onWorktreeAction,
	onManageWorktree,
}: {
	info: WorktreeInfo | null | undefined;
	loading?: boolean;
	onWorktreeAction?: (info: WorktreeInfo, action: WorktreeAction) => void;
	onManageWorktree?: () => void;
}) {
	if (loading) {
		return (
			<div className="flex flex-col gap-1 px-2.5 py-1.5" aria-busy>
				<Skeleton className="h-6 w-2/3" />
				<Skeleton className="h-6 w-1/2" />
			</div>
		);
	}
	if (info && onWorktreeAction) {
		const actions = worktreeActions(info);
		const primary = actions.filter((a) => a !== "discard" && a !== "keep");
		const closing = actions.filter((a) => a === "discard" || a === "keep");
		const safe = worktreeSafeToDiscard(info);
		return (
			<>
				{primary.length ? (
					<DropdownMenuGroup>
						{primary.includes("merge") ? (
							<DropdownMenuItem data-action="worktree-merge" onClick={() => onWorktreeAction(info, "merge")}>
								<GitMergeIcon />
								<span className="truncate" title={`Merge into ${info.base}`}>Merge into {info.base}</span>
							</DropdownMenuItem>
						) : null}
						{primary.includes("squash") ? (
							<DropdownMenuItem data-action="worktree-squash" onClick={() => onWorktreeAction(info, "squash")}>
								<GitMergeIcon />
								<span className="truncate" title={`Squash into ${info.base}`}>Squash into {info.base}</span>
							</DropdownMenuItem>
						) : null}
						{primary.includes("update") ? (
							<DropdownMenuItem data-action="worktree-update" onClick={() => onWorktreeAction(info, "update")}>
								<RotateCwIcon />
								<span className="truncate" title={`Update from ${info.base}`}>Update from {info.base}</span>
							</DropdownMenuItem>
						) : null}
						{primary.includes("commit") ? (
							<DropdownMenuItem data-action="worktree-commit" onClick={() => onWorktreeAction(info, "commit")}>
								<GitCommitHorizontalIcon />
								<span>Ask the agent to commit</span>
							</DropdownMenuItem>
						) : null}
					</DropdownMenuGroup>
				) : null}
				{primary.length && closing.length ? <DropdownMenuSeparator /> : null}
				{closing.length ? (
					<DropdownMenuGroup>
						{closing.includes("discard") ? (
							<DropdownMenuItem
								data-action="worktree-discard"
								variant={safe ? "default" : "destructive"}
								onClick={() => onWorktreeAction(info, "discard")}
							>
								<Trash2Icon />
								<span>{safe ? "Discard worktree" : "Discard worktree…"}</span>
							</DropdownMenuItem>
						) : null}
						{closing.includes("keep") ? (
							<DropdownMenuItem data-action="worktree-keep" onClick={() => onWorktreeAction(info, "keep")}>
								<GitBranchIcon />
								<span>Discard, keep branch</span>
							</DropdownMenuItem>
						) : null}
					</DropdownMenuGroup>
				) : null}
			</>
		);
	}
	if (onManageWorktree) {
		return (
			<DropdownMenuGroup>
				<DropdownMenuItem data-action="worktree-manage" onClick={onManageWorktree}>
					<GitBranchIcon />
					<span>Manage worktree…</span>
				</DropdownMenuItem>
			</DropdownMenuGroup>
		);
	}
	return null;
}

/** Two-line copy menu item for branches and paths in the footer folder/repo menus. */
function CopyMenuItem({ action, label, value, display, onCopy }: { action: string; label: string; value: string; display?: string; onCopy: () => void }) {
	return (
		<DropdownMenuItem data-action={action} onClick={onCopy}>
			<Item size="xs" className="min-w-0 flex-1">
				<ItemMedia variant="icon">
					<CopyIcon />
				</ItemMedia>
				<ItemContent className="min-w-0">
					<ItemTitle>{label}</ItemTitle>
					<ItemDescription className="truncate font-mono" title={value}>
						{display ?? value}
					</ItemDescription>
				</ItemContent>
			</Item>
		</DropdownMenuItem>
	);
}

/** Manages live worktree status fetching on menu open with stale-request cancellation. */
function useWorktreeInfo(
	worktree: { branch: string; path: string } | undefined,
	loadWorktree: (() => Promise<WorktreeInfo | null | undefined>) | undefined,
	preloaded?: WorktreeInfo | null,
) {
	const [loaded, setLoaded] = useState<WorktreeInfo | null | undefined>(preloaded);
	const [loading, setLoading] = useState(false);
	const seq = useRef(0);
	const info = preloaded !== undefined ? preloaded : loaded;

	useEffect(() => {
		seq.current++;
		setLoaded(preloaded);
		setLoading(false);
	}, [worktree?.branch, worktree?.path, preloaded]);

	const onOpenChange = (next: boolean) => {
		if (!next) {
			seq.current++;
			setLoading(false);
			return;
		}
		if (worktree && preloaded === undefined && loadWorktree) {
			const id = ++seq.current;
			setLoading(true);
			void loadWorktree().then(
				(res) => {
					if (seq.current !== id) return;
					setLoaded(res);
					setLoading(false);
				},
				() => {
					if (seq.current !== id) return;
					setLoaded(undefined);
					setLoading(false);
				},
			);
		}
	};

	return { info, loading, onOpenChange };
}
