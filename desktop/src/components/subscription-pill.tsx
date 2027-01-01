import { PauseIcon, PlayIcon } from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { plural } from "../text.ts";

type SubscriptionProps = {
	agent: string;
	count?: number;
	schedules?: number;
	paused: boolean;
	disabled?: boolean;
	onToggle: () => void;
	className?: string;
};

function subscriptionLabel(agent: string, count: number, schedules: number, paused: boolean): string {
	const parts: string[] = [];
	if (count > 0) parts.push(plural(count, "event subscription"));
	if (schedules > 0) parts.push(plural(schedules, "schedule"));
	const what = parts.join(" and ") || plural(count, "event subscription");
	return paused ? `Resume ${agent}'s ${what}` : `Pause ${agent}'s ${what}`;
}

/**
 * Compact pill beside an agent's name in a sidebar section header when it has active event
 * subscriptions or schedules: shows a live dot and pause icon while active, or a yellow "paused"
 * pill with a play icon while paused. Clicking it pauses or resumes without removing sources or
 * schedules or asking again.
 */
export function SubscriptionPill({
	agent,
	count = 0,
	schedules = 0,
	paused,
	disabled = false,
	onToggle,
	className,
}: SubscriptionProps) {
	const label = subscriptionLabel(agent, count, schedules, paused);
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Badge
						variant={paused ? "outline" : "secondary"}
						data-slot="subscription-pill"
						data-agent-action="subscriptions"
						data-state={paused ? "paused" : "active"}
						className={cn(
							// Extend the 16px interior to a 24px target without taking space from the picker.
							"relative h-4.5 cursor-pointer gap-1 overflow-visible px-1.5 text-[11px] leading-none before:absolute before:inset-x-0 before:-inset-y-1 enabled:active:bg-press disabled:pointer-events-none disabled:opacity-50",
							paused
								? "border-warn/35 bg-warn-soft text-warn hover:border-warn/60"
								: "border-border text-muted-foreground hover:border-ring hover:bg-sidebar-accent hover:text-foreground",
							className,
						)}
						render={
							<button
								type="button"
								disabled={disabled}
								aria-pressed={paused}
								aria-label={label}
								onClick={(e) => {
									e.stopPropagation();
									onToggle();
								}}
								onKeyDown={(e) => e.stopPropagation()}
							/>
						}
					>
						{paused ? (
							<>
								<PlayIcon className="size-2.5! fill-current" />
								<span>paused</span>
							</>
						) : (
							<>
								<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-add" />
								<PauseIcon className="size-2.5! fill-current" />
							</>
						)}
					</Badge>
				}
			/>
			<TooltipContent>{label}</TooltipContent>
		</HoverTooltip>
	);
}

/**
 * Sidebar toolbar button beside the agent picker when a single shown agent has event subscriptions
 * or schedules: matches the sibling Search and `+` icon buttons (`SidebarMenuButton`, 32×32, 16px
 * Lucide icon), using the active neutral fill and `warn-ink` play glyph while paused.
 */
export function SubscriptionButton({
	agent,
	count = 0,
	schedules = 0,
	paused,
	disabled = false,
	onToggle,
	className,
}: SubscriptionProps) {
	const label = subscriptionLabel(agent, count, schedules, paused);
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<SidebarMenuButton
						data-slot="subscription-button"
						data-agent-action="subscriptions"
						data-paused={paused || undefined}
						isActive={paused}
						disabled={disabled}
						aria-pressed={paused}
						aria-label={label}
						className={cn("w-8 flex-none", className)}
						onClick={onToggle}
					/>
				}
			>
				{paused ? <PlayIcon className="text-warn-ink" /> : <PauseIcon />}
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</HoverTooltip>
	);
}
