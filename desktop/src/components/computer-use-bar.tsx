import { Maximize2Icon, PictureInPicture2Icon } from "lucide-react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { bridge } from "../bridge.ts";
import { store, type Tab, useModel } from "../model.ts";

/** Presentational bottom bar shown while Pine is actively controlling apps on the owner's computer. */
export function ComputerUseBarView({
	app,
	floating,
	canFloat,
	onToggleFloat,
	onStop,
}: {
	app?: string;
	floating?: boolean;
	canFloat?: boolean;
	onToggleFloat?: () => void;
	onStop: () => void;
}) {
	return (
		<div
			data-slot="computer-use-bar"
			data-floating={floating ? "" : undefined}
			role="status"
			aria-live="polite"
			className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-t border-primary/25 bg-primary/10 px-3 py-1.5 text-xs text-foreground"
		>
			<div className="flex min-w-0 items-center gap-2">
				<span aria-hidden className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" />
				<span className="truncate font-medium">Pine is using your computer</span>
				{app ? <span className="min-w-0 truncate text-muted-foreground">{`· ${app}`}</span> : null}
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{canFloat && onToggleFloat ? (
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

/** Connected bottom bar for a conversation (or any active local computer-use turn in this window). */
export function ComputerUseBar({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);
	const active = tab.computerUse ? tab : s.computerUseTab;
	if (!active?.computerUse) return null;
	const canFloat = !s.remote && typeof bridge.computerFloat === "function" && (s.platform === "darwin" || s.platform === "win32");
	return (
		<ComputerUseBarView
			app={active.computerUse.app}
			floating={s.computerFloating}
			canFloat={canFloat}
			onToggleFloat={canFloat ? () => s.toggleComputerFloat() : undefined}
			onStop={() => void s.stop(active)}
		/>
	);
}
