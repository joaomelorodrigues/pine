import { ArrowUpRightIcon, CrosshairIcon, LayoutTemplateIcon } from "lucide-react";
import { type DesignTouch, isDesignHtmlFile, shortDesignSelector } from "../../../src/design.ts";
import { DesignFrameThumbnail } from "@/components/design-chip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { PreviewCard } from "@/components/preview-card";
import { Button } from "@/components/ui/button";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";
import { basenameOf } from "../design/types.ts";
import { type Item, store, type Tab, useModel } from "../model.ts";

const MAX_BENTO_TILES = 4;

const TOUCH_VERB: Record<DesignTouch["kind"], string> = {
	created: "Created",
	updated: "Updated",
	exported: "Exported",
	shared: "Shared",
};

/** True when a DesignTouch represents an HTML or image artboard frame (not an export or shared CSS asset). */
export function isDesignFrameTouch(touch: DesignTouch): boolean {
	if (touch.kind !== "created" && touch.kind !== "updated") return false;
	if (!touch.workspace || !touch.file) return false;
	return touch.frameKind === "html" || touch.frameKind === "image" || isDesignHtmlFile(touch.file);
}

const workspaceKey = (touch: Pick<DesignTouch, "scope" | "workspace">): string =>
	`${touch.scope ?? "agent"}\0${touch.workspace}`;

/**
 * Extracts artboard frame touches sorted most-recently-touched first (breaking equal timestamps
 * by original order so `design open`'s primary file stays first), plus the latest shared-asset
 * timestamp per workspace so CSS edits refresh frame previews live.
 */
export function orderDesignFrameTouches(touches: ReadonlyArray<DesignTouch>): {
	frames: DesignTouch[];
	sharedAtByWorkspace: Map<string, number>;
} {
	const sharedAtByWorkspace = new Map<string, number>();
	const indexed: Array<{ touch: DesignTouch; idx: number }> = [];
	for (let idx = 0; idx < touches.length; idx++) {
		const touch = touches[idx];
		if (touch.kind === "shared") {
			const k = workspaceKey(touch);
			sharedAtByWorkspace.set(k, Math.max(sharedAtByWorkspace.get(k) ?? 0, touch.at));
			continue;
		}
		if (isDesignFrameTouch(touch)) indexed.push({ touch, idx });
	}
	indexed.sort((a, b) => (b.touch.at !== a.touch.at ? b.touch.at - a.touch.at : a.idx - b.idx));
	return { frames: indexed.map((entry) => entry.touch), sharedAtByWorkspace };
}

export interface LatestDesignPreview {
	task: number;
	agent: string;
	answerId?: number;
	frames: DesignTouch[];
	sharedAtByWorkspace: Map<string, number>;
	active: boolean;
	/** Index in `visibleItems` right after which the preview card anchors, or `-1` to place at the end. */
	anchorAfterIndex: number;
}

/**
 * Resolves whether the latest turn in `visibleItems` should show an inline Design preview card
 * (live while editing, or settled on the latest finished turn; earlier turns keep compact chips).
 */
export function selectLatestDesignPreview(visibleItems: ReadonlyArray<Item>, tab: Tab): LatestDesignPreview | undefined {
	if (tab.kind !== "chat") return undefined;

	// 1. Active live turn with recorded Design frame touches.
	if (tab.designTouchesByTask.size > 0) {
		let liveTask: number | undefined;
		let liveTouches: DesignTouch[] | undefined;
		for (const [taskId, touches] of tab.designTouchesByTask) {
			if (tab.running.has(taskId)) {
				liveTask = taskId;
				liveTouches = touches;
			}
		}
		if (liveTask === undefined) {
			const lastEntry = [...tab.designTouchesByTask.entries()].at(-1);
			if (lastEntry) {
				liveTask = lastEntry[0];
				liveTouches = lastEntry[1];
			}
		}
		if (liveTask !== undefined && liveTouches?.length) {
			const { frames, sharedAtByWorkspace } = orderDesignFrameTouches(liveTouches);
			if (frames.length > 0) {
				let anchorAfterIndex = -1;
				for (let idx = visibleItems.length - 1; idx >= 0; idx--) {
					const it = visibleItems[idx];
					if (it.t === "user" || it.t === "guest") break;
					if (it.t === "work") {
						anchorAfterIndex = idx;
						break;
					}
				}
				const liveAnswer = tab.answers.get(liveTask);
				return {
					task: liveTask,
					agent: liveAnswer?.agent ?? tab.agent,
					answerId: liveAnswer?.id,
					frames,
					sharedAtByWorkspace,
					active: tab.busy,
					anchorAfterIndex,
				};
			}
		}
	}

	// 2. Settled latest turn: walk backwards until the latest turn-level item.
	for (let idx = visibleItems.length - 1; idx >= 0; idx--) {
		const it = visibleItems[idx];
		if (it.t === "user" || it.t === "guest" || it.t === "work") return undefined;
		if (it.t !== "answer") continue;
		const { frames, sharedAtByWorkspace } = orderDesignFrameTouches(it.designTouches ?? []);
		if (frames.length === 0) return undefined;
		// Anchor right after the turn's work block when present so transitioning from live to finished never jumps.
		let anchorAfterIndex = idx;
		for (let j = idx - 1; j >= 0; j--) {
			const prev = visibleItems[j];
			if (prev.t === "user" || prev.t === "guest" || prev.t === "answer") break;
			if (prev.t === "work") {
				anchorAfterIndex = j;
				break;
			}
		}
		return {
			task: it.task,
			agent: it.agent,
			answerId: it.id,
			frames,
			sharedAtByWorkspace,
			active: it.live,
			anchorAfterIndex,
		};
	}

	return undefined;
}

function frameTitleOf(touch: DesignTouch): string {
	return touch.label?.trim() || basenameOf(touch.file) || touch.workspaceName || touch.workspace;
}

function frameSubtitleOf(touch: DesignTouch, active: boolean): string {
	const sel = touch.selector ? shortDesignSelector(touch.selector) : "";
	const verb = active ? "Updating…" : TOUCH_VERB[touch.kind];
	const parts = [touch.workspaceName || touch.workspace, sel || undefined, verb].filter(Boolean);
	return parts.join(" · ");
}

function touchVersionOf(touch: DesignTouch, sharedAtByWorkspace?: Map<string, number>): number {
	const sharedAt = sharedAtByWorkspace?.get(workspaceKey(touch)) ?? 0;
	return Math.max(touch.at, sharedAt);
}

export interface DesignPreviewCardProps {
	agent: string;
	session?: string;
	frames: ReadonlyArray<DesignTouch>;
	sharedAtByWorkspace?: Map<string, number>;
	active?: boolean;
	/** Optional static preview URLs keyed by `touch.file` for Storybook stories. */
	previewSrcs?: Record<string, string>;
	onOpen?: (touch: DesignTouch) => void;
}

/**
 * Presentational inline preview card for the latest turn's Design frames.
 * - 1 frame: reuses the exact horizontal `PreviewCard` from #730.
 * - 2 frames: two-column Bento side-by-side.
 * - 3 frames: asymmetric Bento with the most recently edited frame as hero left + 2 stacked right.
 * - 4+ frames: 2×2 Bento grid with a `+N more` action in the header when more than 4 frames were touched.
 */
export function DesignPreviewCard({
	agent,
	session,
	frames,
	sharedAtByWorkspace,
	active = false,
	previewSrcs,
	onOpen,
}: DesignPreviewCardProps) {
	if (frames.length === 0) return null;

	// Single frame: exact #730 horizontal card composition.
	if (frames.length === 1) {
		const touch = frames[0];
		const title = frameTitleOf(touch);
		const sel = touch.selector ? shortDesignSelector(touch.selector) : "";
		const Icon = sel ? CrosshairIcon : LayoutTemplateIcon;
		return (
			<PreviewCard
				dataSlot="design-preview-card"
				dataMode="single"
				icon={Icon}
				title={title}
				description={frameSubtitleOf(touch, active)}
				active={active}
				activeTone="info"
				actionLabel={`Open ${title} in Design`}
				actionDataAttr="open-design-frame"
				onAction={onOpen ? () => onOpen(touch) : undefined}
				media={
					<DesignFrameThumbnail
						agent={agent}
						session={session}
						workspace={touch.workspace}
						scope={touch.scope}
						file={touch.file}
						title={title}
						frameKind={touch.frameKind}
						selector={touch.selector}
						nodeId={touch.nodeId}
						version={touchVersionOf(touch, sharedAtByWorkspace)}
						previewSrc={touch.file ? previewSrcs?.[touch.file] : undefined}
						fit="smart"
					/>
				}
			/>
		);
	}

	// Multiple frames: adaptive Bento inside the same max-w-lg card surface.
	const visible = frames.slice(0, MAX_BENTO_TILES);
	const extraCount = frames.length - visible.length;
	const layout: "pair" | "hero" | "grid" =
		visible.length === 2 ? "pair" : visible.length === 3 ? "hero" : "grid";
	const workspaces = new Set(frames.map((f) => f.workspaceName || f.workspace));
	const headerTitle = workspaces.size === 1 ? [...workspaces][0] : "Design frames";
	const headerStatus = active ? `${frames.length} frames · Updating…` : `${frames.length} frames`;
	const primary = visible[0];

	return (
		<div
			data-slot="design-preview-card"
			data-mode={layout}
			data-active={active ? "" : undefined}
			className="flex w-full max-w-lg flex-col gap-2 rounded-lg border border-border bg-card p-2.5 text-sm"
		>
			<div className="flex items-center justify-between gap-2 px-0.5">
				<div className="flex min-w-0 items-center gap-1.5">
					<LayoutTemplateIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate font-medium text-foreground">{headerTitle}</span>
					<span className="shrink-0 text-xs text-muted-foreground">· {headerStatus}</span>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{extraCount > 0 && onOpen ? (
						<Button
							variant="ghost"
							size="xs"
							data-action="open-design-workspace"
							onClick={() => onOpen(primary)}
							className="h-6 px-1.5 text-xs text-muted-foreground"
						>
							+{extraCount} more
						</Button>
					) : null}
					{onOpen ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-xs"
										data-action="open-design-workspace"
										aria-label={`Open ${headerTitle} in Design`}
										onClick={() => onOpen(primary)}
									/>
								}
							>
								<ArrowUpRightIcon />
							</TooltipTrigger>
							<TooltipContent side="top">{`Open ${headerTitle} in Design`}</TooltipContent>
						</HoverTooltip>
					) : null}
				</div>
			</div>

			<div
				className={cn(
					"grid gap-2",
					layout === "hero" ? "grid-cols-2 grid-rows-2 sm:grid-cols-[1.2fr_1fr]" : "grid-cols-2",
				)}
			>
				{visible.map((touch, i) => {
					const title = frameTitleOf(touch);
					const sel = touch.selector ? shortDesignSelector(touch.selector) : "";
					const isHero = layout === "hero" && i === 0;
					const stageClass = isHero
						? "min-h-44 flex-1"
						: layout === "pair"
							? "h-28"
							: "h-24";
					const subline = isHero
						? [sel || undefined, active ? "Updating…" : TOUCH_VERB[touch.kind]].filter(Boolean).join(" · ")
						: sel || undefined;
					return (
						<button
							key={`${touch.scope ?? ""}:${touch.workspace}:${touch.file ?? ""}:${i}`}
							type="button"
							data-slot="design-preview-tile"
							data-action="open-design-frame"
							disabled={!onOpen}
							onClick={onOpen ? () => onOpen(touch) : undefined}
							aria-label={`Open ${title} in Design`}
							className={cn(
								"group/tile flex min-w-0 flex-col overflow-hidden rounded-md border bg-muted/40 text-left outline-none transition-colors hover:border-foreground/25 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default",
								isHero && "row-span-2",
							)}
						>
							<div className={cn("relative w-full overflow-hidden bg-muted/60", stageClass)}>
								<DesignFrameThumbnail
									agent={agent}
									session={session}
									workspace={touch.workspace}
									scope={touch.scope}
									file={touch.file}
									title={title}
									frameKind={touch.frameKind}
									selector={touch.selector}
									nodeId={touch.nodeId}
									version={touchVersionOf(touch, sharedAtByWorkspace)}
									previewSrc={touch.file ? previewSrcs?.[touch.file] : undefined}
									fit="smart"
								/>
								{active && i === 0 ? (
									<span
										aria-hidden
										className="pointer-events-none absolute top-2 left-2 size-2 rounded-full bg-info ring-2 ring-background/70 motion-safe:animate-pulse"
									/>
								) : null}
							</div>
							<div className="flex items-center justify-between gap-1.5 border-t bg-card px-2 py-1.5">
								<div className="min-w-0 flex-1">
									<div className="truncate text-xs font-medium text-foreground">{title}</div>
									{subline ? (
										<div className="truncate text-[11px] text-muted-foreground">{subline}</div>
									) : null}
								</div>
								<ArrowUpRightIcon className="size-3 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/tile:opacity-100" />
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
}

/** Connected inline preview card for the latest Design frame(s) touched in a conversation. */
export function DesignPreviewSlot({ tab, preview }: { tab: Tab; preview: LatestDesignPreview }) {
	useModel(tab);
	if (tab.kind !== "chat" || preview.frames.length === 0) return null;
	return (
		<DesignPreviewCard
			agent={preview.agent}
			session={tab.session}
			frames={preview.frames}
			sharedAtByWorkspace={preview.sharedAtByWorkspace}
			active={preview.active}
			onOpen={(touch) => {
				store.focusDesignTarget(tab, {
					workspace: touch.workspace,
					scope: touch.scope,
					file: touch.file,
					kind: touch.kind,
					nodeId: touch.nodeId,
					selector: touch.selector,
					lines: touch.lines,
				});
			}}
		/>
	);
}
