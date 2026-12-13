import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import type { MenuEntry } from "@/components/page-menu";
import { store } from "../model.ts";

/** The one agent something started from the side bar is with, when only one is shown (or there is only one). */
export const oneAgent = () => store.soleAgent() ?? (store.scopedAgents().length === 1 ? store.scopedAgents()[0] : undefined);

/** The agents shown, as the items of a menu, the ones with something going on first. */
export function AgentItems({ onPick }: { onPick: (agent: string) => void }) {
	return (
		<>
			{store.agentsActivityFirst().map((a) => (
				<DropdownMenuItem key={a.id} data-agent={a.id} onClick={() => onPick(a.id)}>
					<AgentAvatar agent={a} size="xs" />
					{a.id}
				</DropdownMenuItem>
			))}
		</>
	);
}

/** The same agents as the entries of a submenu of a right click's menu (`MenuEntry.items`), their ids under `prefix`. */
export const agentEntries = (prefix: string): MenuEntry[] => store.agentsActivityFirst().map((a) => ({ id: `${prefix}${a.id}`, label: a.id }));

/**
 * A button that starts something with an agent (`render`: a side-bar button or a line's action, `children` its
 * content). When `agent` is given (the place already names one), or only one agent is shown, it starts with that one;
 * with several it opens a menu of them under `label`. `tooltip` says what it does, for the agent it is for or for
 * none, and `kbd` its shortcut.
 */
export function StartWith({ agent, render, label, tooltip, kbd, onPick, children }: { agent?: string; render: ReactElement<{ onClick?: () => void }>; label: string; tooltip: (agent?: string) => string; kbd?: string; onPick: (agent: string) => void; children: ReactNode }) {
	const who = agent ?? oneAgent()?.id;
	if (who) {
		return (
			<HoverTooltip>
				<TooltipTrigger render={cloneElement(render, { onClick: () => onPick(who) })}>{children}</TooltipTrigger>
				<TooltipContent side="bottom">
					{tooltip(who)}
					{kbd ? <Kbd>{kbd}</Kbd> : null}
				</TooltipContent>
			</HoverTooltip>
		);
	}
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger render={render} />}>{children}</TooltipTrigger>
				<TooltipContent side="bottom">
					{tooltip()}
					{kbd ? <Kbd>{kbd}</Kbd> : null}
				</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit max-w-(--available-width) min-w-48">
				<DropdownMenuGroup>
					<DropdownMenuLabel className="wrap-anywhere">{label}</DropdownMenuLabel>
					<AgentItems onPick={onPick} />
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** What a lens starts, where there are several kinds of it: an icon button beside the picker, and a menu of the kinds. */
export function AddMenu({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger render={<SidebarMenuButton data-actions="lens" disabled={disabled} className="w-8 flex-none" aria-label={label} />} />}>
					<PlusIcon />
				</TooltipTrigger>
				<TooltipContent side="bottom">{label}</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit min-w-56">
				<DropdownMenuGroup>{children}</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Empty-state dropdown button that offers the lens's creation items. */
export function AddButton({ action, label, children }: { action: string; label: string; children: ReactNode }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button size="sm" data-empty-action={action} />}>
				<PlusIcon data-icon="inline-start" />
				{label}
				<ChevronDownIcon data-icon="inline-end" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="center" className="w-fit min-w-56">
				<DropdownMenuGroup>{children}</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
