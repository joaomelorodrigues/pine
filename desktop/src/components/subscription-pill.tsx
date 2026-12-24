import { PauseIcon, PlayIcon } from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { plural } from "../text.ts";
import { agentName } from "../agent-names.ts";

/**
 * Compact pill beside an agent's name when it has active event subscriptions or schedules: shows a
 * live dot and pause icon while active, or a yellow "paused" pill with a play icon while paused.
 * Clicking it pauses or resumes without removing sources or schedules or asking again.
 */
export function SubscriptionPill({
	agent,
	count = 0,
	schedules = 0,
	paused,
	disabled = false,
	onToggle,
	className,
}: {
	agent: string;
	count?: number;
	schedules?: number;
	paused: boolean;
	disabled?: boolean;
	onToggle: () => void;
	className?: string;
}) {
	const parts: string[] = [];
	if (count > 0) parts.push(plural(count, "event subscription"));
	if (schedules > 0) parts.push(plural(schedules, "schedule"));
	const what = parts.join(" and ") || plural(count, "event subscription");
	const label = paused ? `Resume ${agentName(agent)}'s ${what}` : `Pause ${agentName(agent)}'s ${what}`;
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
