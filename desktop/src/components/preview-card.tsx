import { ArrowUpRightIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";

export interface PreviewCardProps {
	/** Thumbnail/stage content rendered inside the left 16:10-ish frame button. */
	media: ReactNode;
	icon: ComponentType<{ className?: string }>;
	title: string;
	description?: string;
	/** Pulsing live activity dot in the top-left of the media thumbnail. */
	active?: boolean;
	activeTone?: "info" | "primary";
	/** Accessible label & tooltip for clicking the thumbnail or trailing action button. */
	actionLabel?: string;
	onAction?: () => void;
	actionDataAttr?: string;
	dataSlot?: string;
	dataMode?: string;
	className?: string;
}

/**
 * Shared compact inline preview card (introduced in #730 for background app control
 * and reused for live/latest Design frames). Composed from stock shadcn `Item`.
 */
export function PreviewCard({
	media,
	icon: Icon,
	title,
	description,
	active = false,
	activeTone = "info",
	actionLabel,
	onAction,
	actionDataAttr,
	dataSlot = "preview-card",
	dataMode,
	className,
}: PreviewCardProps) {
	return (
		<Item
			data-slot={dataSlot}
			data-mode={dataMode}
			data-active={active ? "" : undefined}
			variant="outline"
			size="sm"
			className={cn("max-w-lg flex-nowrap items-stretch gap-3 bg-card p-2.5", className)}
		>
			<button
				type="button"
				data-action={actionDataAttr}
				disabled={!onAction}
				onClick={onAction}
				aria-label={actionLabel}
				className="relative h-24 w-32 shrink-0 overflow-hidden rounded-md border bg-muted/60 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default min-[420px]:h-28 min-[420px]:w-44 sm:w-48"
			>
				{media}
				{active ? (
					<span
						aria-hidden
						className={cn(
							"pointer-events-none absolute top-2 left-2 size-2 rounded-full ring-2 ring-background/70 motion-safe:animate-pulse",
							activeTone === "primary" ? "bg-primary" : "bg-info",
						)}
					/>
				) : null}
			</button>
			<ItemContent className="min-w-0 justify-center py-0.5">
				<ItemTitle className="max-w-full gap-1.5">
					<Icon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate">{title}</span>
				</ItemTitle>
				{description ? <ItemDescription className="line-clamp-2 text-xs">{description}</ItemDescription> : null}
			</ItemContent>
			{onAction ? (
				<ItemActions className="shrink-0 self-start">
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action={actionDataAttr}
									aria-label={actionLabel}
									onClick={onAction}
								/>
							}
						>
							<ArrowUpRightIcon />
						</TooltipTrigger>
						<TooltipContent side="top">{actionLabel}</TooltipContent>
					</HoverTooltip>
				</ItemActions>
			) : null}
		</Item>
	);
}
