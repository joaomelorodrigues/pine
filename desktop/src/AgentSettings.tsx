import { SettingsIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SHEET_CLOSE, SideSheet } from "@/components/side-sheet";
import { useAnimatedPresence } from "@/hooks/use-animated-presence";
import { store, useModel } from "./model.ts";
import { AgentSettingsPage } from "./Settings.tsx";
import { agentName } from "./agent-names.ts";

/** The agent's own settings, beside the conversation, as Attention is. */
export function AgentSettingsDrawer({ sheet = store.sheets, hosted = false }: { sheet?: boolean; hosted?: boolean } = {}) {
	const s = useModel(store);
	const presence = useAnimatedPresence(s.agentSettingsOpen, 220);
	const id = s.agentSettingsId;
	const agent = id ? s.agent(id) : undefined;
	if ((!hosted && !presence.mounted) || !id || !agent) return null;
	const title = `${agentName(id)} settings`;
	const bar = (
		<>
			<SettingsIcon className="size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0 truncate font-medium text-foreground">{title}</span>
			<span className="flex-1" />
			<HoverTooltip>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="icon-sm"
							className={SHEET_CLOSE}
							aria-label="Close agent settings"
							onClick={() => s.closeAgentSettings()}
						/>
					}
				>
					<XIcon />
				</TooltipTrigger>
				<TooltipContent side="left">Close agent settings</TooltipContent>
			</HoverTooltip>
		</>
	);
	const drawer = (
		<SideSheet
			slot="agent-settings-drawer"
			title={title}
			sheet={sheet}
			open={s.agentSettingsOpen}
			bar={bar}
			barClassName={!sheet ? cn("[-webkit-app-region:drag]", s.platform !== "darwin" && "pr-window-controls") : undefined}
			onClose={() => s.closeAgentSettings()}
		>
			<AgentSettingsPage id={id} />
		</SideSheet>
	);
	if (sheet || hosted) return drawer;
	return (
		<div
			data-slot="agent-settings-drawer-shell"
			data-state={presence.shown ? "open" : "closed"}
			inert={!s.agentSettingsOpen ? true : undefined}
			onTransitionEnd={presence.onTransitionEnd}
			className="flex min-h-0 flex-none overflow-hidden"
		>
			<div
				data-slot="agent-settings-drawer-inner"
				data-state={presence.shown ? "open" : "closed"}
				className="flex w-[min(28rem,44vw)] flex-none py-1.5 pr-1.5"
			>
				{drawer}
			</div>
		</div>
	);
}
