import { Maximize2Icon, PictureInPicture2Icon } from "lucide-react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";
import type { ComputerMode } from "../api.ts";
import { bridge } from "../bridge.ts";
import { store, type Tab, useModel } from "../model.ts";

/** Presentational status bar shown while Pine is actively controlling an app or the screen. */
export function ComputerUseBarView({
	app,
	mode = "foreground",
	floating,
	canFloat,
	previewHidden,
	onTogglePreview,
	onToggleFloat,
	onStop,
}: {
	app?: string;
	mode?: ComputerMode;
	floating?: boolean;
	canFloat?: boolean;
	previewHidden?: boolean;
	onTogglePreview?: () => void;
	onToggleFloat?: () => void;
	onStop: () => void;
}) {
	const background = mode === "background";
	return (
		<div
			data-slot="computer-use-bar"
			data-mode={mode}
			data-floating={floating ? "" : undefined}
			role="status"
			aria-live="polite"
			className={cn(
				"flex min-h-9 shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-xs text-foreground",
				background ? "bg-muted/40" : "border-primary/25 bg-primary/10",
			)}
		>
			<div className="flex min-w-0 items-center gap-2">
				<span
					aria-hidden
					className={cn(
						"size-2 shrink-0 rounded-full motion-safe:animate-pulse",
						background ? "bg-info" : "bg-primary",
					)}
				/>
				<span className="truncate font-medium">
					{background && app ? `Pine is using ${app}` : "Pine is using your computer"}
				</span>
				{background ? (
					<span className="min-w-0 truncate text-muted-foreground">· in background</span>
				) : app ? (
					<span className="min-w-0 truncate text-muted-foreground">{`· ${app}`}</span>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{onTogglePreview ? (
					<Button
						variant="ghost"
						size="xs"
						data-action="toggle-computer-preview"
						onClick={onTogglePreview}
					>
						{previewHidden ? "Show preview" : "Hide preview"}
					</Button>
				) : null}
				{!background && canFloat && onToggleFloat ? (
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action="toggle-computer-float"
									aria-label={floating ? "Restore full window" : "Float compact window"}
									onClick={onToggleFloat}
								/>
							}
						>
							{floating ? <Maximize2Icon /> : <PictureInPicture2Icon />}
						</TooltipTrigger>
						<TooltipContent side="top">{floating ? "Restore full window" : "Float compact window"}</TooltipContent>
					</HoverTooltip>
				) : null}
				<Button variant="destructive" size="xs" data-action="stop-computer-use" onClick={onStop}>
					Stop
				</Button>
			</div>
		</div>
	);
}

/** Connected status bar for a conversation (or any active local computer-use turn in this window). */
export function ComputerUseBar({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);
	const active = tab.computerUse ? tab : s.computerUseTab;
	if (!active?.computerUse) return null;
	const mode = active.computerUse.mode;
	const canFloat = mode === "foreground" && !s.remote && typeof bridge.computerFloat === "function" && (s.platform === "darwin" || s.platform === "win32");
	const hasPreview = active === tab && Boolean(active.computerUse.app || active.computerPreviewApp);
	return (
		<ComputerUseBarView
			app={active.computerUse.app}
			mode={mode}
			floating={s.computerFloating}
			canFloat={canFloat}
			previewHidden={active.computerPreviewHidden}
			onTogglePreview={hasPreview ? () => s.toggleComputerPreview(active) : undefined}
			onToggleFloat={canFloat ? () => s.toggleComputerFloat() : undefined}
			onStop={() => void s.stop(active)}
		/>
	);
}
