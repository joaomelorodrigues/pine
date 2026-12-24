import { cn } from "cn";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import type { MenuEntry } from "@/components/page-menu";
import type { AgentInfo } from "../api.ts";
import { store } from "../model.ts";
import { agentName } from "../agent-names.ts";

/** Remote peer agents in the side bar's scope (picked ones, or every paired peer's remote agents for All agents). */
const scopedPeerAgents = (): AgentInfo[] => {
	const ids = store.scope.length ? store.scope.filter((id) => store.isPeerTarget(id)) : store.peerAgents.map((p) => p.target);
	return ids.flatMap((id) => store.sidebarAgent(id) ?? []);
};

/** The one agent something started from the side bar is with, when only one is shown (or there is only one). */
export const oneAgent = (includePeers = false): AgentInfo | undefined => {
	if (includePeers) {
		const sole = store.soleAgent();
		if (sole) return sole;
		const local = store.scopedAgents();
		const peers = scopedPeerAgents();
		return local.length + peers.length === 1 ? (local[0] ?? peers[0]) : undefined;
	}
	const local = store.scopedAgents();
	return local.length === 1 ? local[0] : undefined;
};

/** The agents shown, as the items of a menu, the ones with something going on first. */
export function AgentItems({ agents = store.agentsActivityFirst(), onPick }: { agents?: AgentInfo[]; onPick: (agent: string) => void }) {
	return (
		<>
			{agents.map((a) => (
				<DropdownMenuItem key={a.id} data-agent={a.id} onClick={() => onPick(a.id)}>
					<AgentAvatar agent={a} size="xs" />
					<span className="min-w-0 flex-1 truncate">{agentName(a.id)}</span>
				</DropdownMenuItem>
			))}
		</>
	);
}

function PeerAgentItems({ agents, onPick }: { agents: AgentInfo[]; onPick: (agent: string) => void }) {
	return (
		<>
			{agents.map((a) => {
				const entry = store.peerAgentEntry(a.id);
				return (
					<DropdownMenuItem key={a.id} data-agent={a.id} onClick={() => onPick(a.id)}>
						<AgentAvatar agent={a} size="xs" />
						<span className="min-w-0 flex-1 truncate">{agentName(a.id)}</span>
						{entry ? (
							<span
								aria-label={entry.online ? "Online" : "Offline"}
								className={cn("size-2 shrink-0 rounded-full", entry.online ? "bg-add" : "bg-muted-foreground/40")}
							/>
						) : null}
					</DropdownMenuItem>
				);
			})}
		</>
	);
}

/** The same agents as the entries of a submenu of a right click's menu (`MenuEntry.items`), their ids under `prefix`. */
export const agentEntries = (prefix: string): MenuEntry[] => store.agentsActivityFirst().map((a) => ({ id: `${prefix}${a.id}`, label: agentName(a.id) }));

/**
 * A button that starts something with an agent (`render`: a side-bar button or a line's action, `children` its
 * content). When `agent` is given (the place already names one), or only one agent is shown, it starts with that one;
 * with several it opens a menu of them under `label`. `tooltip` says what it does, for the agent it is for or for
 * none, and `kbd` its shortcut.
 */
export function StartWith({
	agent,
	includePeers,
	render,
	label,
	tooltip,
	kbd,
	onPick,
	children,
}: {
	agent?: string;
	includePeers?: boolean;
	render: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
	label: string;
	tooltip: (agent?: string) => string;
	kbd?: string;
	onPick: (agent: string) => void;
	children: ReactNode;
}) {
	const who = agent ?? oneAgent(includePeers)?.id;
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
	const local = store.agentsActivityFirst();
	const peers = includePeers ? scopedPeerAgents() : [];
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger disabled={render.props.disabled || local.length + peers.length === 0} render={render} />}>{children}</TooltipTrigger>
				<TooltipContent side="bottom">
					{tooltip()}
					{kbd ? <Kbd>{kbd}</Kbd> : null}
				</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit max-w-(--available-width) min-w-48">
				{local.length ? (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="wrap-anywhere">{label}</DropdownMenuLabel>
						<AgentItems agents={local} onPick={onPick} />
					</DropdownMenuGroup>
				) : null}
				{local.length && peers.length ? <DropdownMenuSeparator /> : null}
				{peers.length ? (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="wrap-anywhere">{local.length ? "Peers" : label}</DropdownMenuLabel>
						<PeerAgentItems agents={peers} onPick={onPick} />
					</DropdownMenuGroup>
				) : null}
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
