import { ArrowUpRightIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { type ComponentProps, useSyncExternalStore } from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { InlineSoundBars } from "@/components/inline-meter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { InputGroupButton } from "@/components/ui/input-group";
import { Separator } from "@/components/ui/separator";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { store, type Tab } from "../model.ts";
import { readAloud, supportsSpeech } from "../read-aloud.ts";
import { agentName } from "../agent-names.ts";

/** Live 6-bar meter bound to the Read Aloud meter store so parent rows never re-render at 10 Hz. */
export function ReadAloudInlineBars({ loading = false, stopOnHover = true, className }: { loading?: boolean; stopOnHover?: boolean; className?: string }) {
	const meter = useSyncExternalStore(readAloud.subscribeMeter, readAloud.meterSnapshot);
	return (
		<InlineSoundBars
			bars={meter.bars}
			pulse={{ at: meter.speechPulseAt, seq: meter.speechPulseSeq, active: meter.hasSpeechPulse }}
			loading={loading}
			stopOnHover={stopOnHover}
			className={className}
		/>
	);
}

/** Continuous Read Aloud as an item of the chat menu. */
export function ReadAloudItem({ tab }: { tab: Tab }) {
	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	if (!supportsSpeech(store.platform)) return null;
	return (
		<DropdownMenuCheckboxItem data-window-menu="read-aloud" checked={snap.continuousTab === tab} closeOnClick onCheckedChange={() => readAloud.toggleContinuous(tab)}>
			<Volume2Icon />
			Read answers aloud
		</DropdownMenuCheckboxItem>
	);
}

/** Continuous Read Aloud toggle in `Composer` beside `Mic` (exclusive to one conversation across tabs & windows). */
export function ReadAloudComposerButton({
	tab,
	toolOffset,
}: {
	tab: Tab;
	toolOffset?: ComponentProps<typeof TooltipContent>["sideOffset"];
}) {
	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	if (!supportsSpeech(store.platform) || (tab.kind !== "chat" && tab.kind !== "peer-chat")) return null;
	const on = snap.continuousTab === tab;
	const speaking = on && snap.speakingSource === "continuous";
	const otherTab = !on && snap.continuousTab ? snap.continuousTab : undefined;
	const remote = !on && !snap.continuousTab ? snap.remoteOwner : undefined;
	const elsewhere = otherTab
		? {
				agent: otherTab.agent,
				title: store.titleOf(otherTab.agent, otherTab.session),
				speaking: snap.speakingSource === "continuous",
				loading: snap.speakingSource === "continuous" && snap.speakingPhase === "loading",
				crossWindow: false,
			}
		: remote
			? {
					agent: remote.agent,
					title: remote.title,
					speaking: remote.speaking,
					loading: Boolean(remote.loading),
					crossWindow: true,
				}
			: undefined;

	if (elsewhere) {
		const statusLabel = elsewhere.speaking ? "Speaking" : "Armed";
		const ariaLabel = `Read aloud ${elsewhere.speaking ? "speaking" : "armed"} in ${agentName(elsewhere.agent)}${elsewhere.title ? ` · ${elsewhere.title}` : ""} — jump to conversation`;
		const indicator = (sizeClass?: string) =>
			elsewhere.speaking ? (
				elsewhere.crossWindow ? (
					<InlineSoundBars loading={elsewhere.loading} className={cn("text-primary", sizeClass)} />
				) : (
					<ReadAloudInlineBars loading={elsewhere.loading} stopOnHover={false} className={cn("text-primary", sizeClass)} />
				)
			) : (
				<Volume2Icon className={cn("text-primary", sizeClass)} />
			);
		return (
			<HoverCard>
				<HoverCardTrigger
					delay={10}
					closeDelay={100}
					render={
						<InputGroupButton
							variant="secondary"
							size="sm"
							className="h-8 max-w-36 gap-1.5 rounded-full px-2 text-xs text-muted-foreground hover:text-foreground @max-sm/bar:size-7 @max-sm/bar:px-0"
							data-action="read-aloud"
							data-state={elsewhere.speaking ? "elsewhere-speaking" : "elsewhere-armed"}
							aria-label={ariaLabel}
							onClick={() => readAloud.focusContinuous()}
						/>
					}
				>
					{indicator()}
					<span className="max-w-24 truncate font-medium text-foreground @max-sm/bar:hidden">{agentName(elsewhere.agent)}</span>
					<ArrowUpRightIcon data-icon="inline-end" className="text-muted-foreground @max-sm/bar:hidden" />
				</HoverCardTrigger>
				<HoverCardContent side="top" align="end" className="flex w-72 flex-col gap-2.5">
					<div className="flex items-start gap-2.5">
						<AgentAvatar agent={store.sidebarAgent(elsewhere.agent) ?? { id: elsewhere.agent }} size="sm" className="mt-0.5 shrink-0" />
						<div className="min-w-0 flex-1">
							<div className="flex flex-wrap items-center gap-1.5">
								<span className="truncate text-xs font-medium text-foreground">{agentName(elsewhere.agent)}</span>
								<Badge variant="secondary" className="h-4 gap-1 px-1.5 text-[11px]">
									{indicator("size-2.5")}
									{statusLabel}
								</Badge>
								{elsewhere.crossWindow ? (
									<Badge variant="outline" className="h-4 px-1.5 text-[11px] text-muted-foreground">
										Other window
									</Badge>
								) : null}
							</div>
							<p className="mt-0.5 truncate text-xs text-muted-foreground" title={elsewhere.title || elsewhere.agent}>
								{elsewhere.title || elsewhere.agent}
							</p>
						</div>
					</div>
					<Separator />
					<div className="flex items-center gap-1.5">
						<Button variant="ghost" size="xs" className="mr-auto" data-action="read-aloud-switch" onClick={() => readAloud.toggleContinuous(tab)}>
							<Volume2Icon data-icon="inline-start" />
							Switch here
						</Button>
						<Button variant="outline" size="xs" data-action="read-aloud-open" onClick={() => readAloud.focusContinuous()}>
							Open
						</Button>
						<Button variant="secondary" size="xs" data-action="read-aloud-stop" onClick={() => readAloud.stopContinuousAny()}>
							<SquareIcon data-icon="inline-start" className="size-2.5! fill-current" />
							Stop
						</Button>
					</div>
				</HoverCardContent>
			</HoverCard>
		);
	}

	// Beside the list of agents it is turned on in the chat menu (`ReadAloudItem`): here only while it is on, to stop it.
	if (!on) return null;
	const label = on ? "Stop read aloud" : "Read aloud";
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<InputGroupButton
						size="icon-sm"
						variant={on ? "secondary" : "ghost"}
						className={cn("rounded-full max-md:size-9 md:@max-sm/bar:size-7", speaking && "group/audio")}
						data-action="read-aloud"
						data-state={speaking ? "speaking" : on ? "armed" : "off"}
						aria-pressed={on}
						aria-label={label}
						onClick={() => readAloud.toggleContinuous(tab)}
					/>
				}
			>
				{speaking ? <ReadAloudInlineBars loading={snap.speakingPhase === "loading"} /> : <Volume2Icon />}
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={toolOffset}>
				{label}
			</TooltipContent>
		</HoverTooltip>
	);
}
