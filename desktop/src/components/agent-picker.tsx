import { computerName, remoteAgentAbout, remoteAgentInList } from "../peer-names.ts";
import { cn } from "cn";
import { type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useResizeObserver } from "usehooks-ts";
import { ChevronsUpDownIcon, EllipsisIcon, Link2Icon, PauseIcon, PlusIcon, SquareCheckIcon, SquareIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TileBadges } from "@/components/tile-badges";
import { AgentAvatar } from "@/components/agent-avatar";
import { BotsIcon } from "@/components/bots-icon";
import { HoverTooltip } from "@/components/hover-tooltip";
import { type Standing, type TileStatus, tileStatusOf } from "@/standing";
import { macKeys, plural } from "@/text";
import { agentName } from "../agent-names.ts";

export type PickerAgent = { id: string; color?: string; main?: boolean; description?: string; model?: string; subscriptions?: number; schedules?: number; subscriptionsPaused?: boolean };
export type PickerPeerAgent = { target: string; agent: string; peer: string; description?: string; online: boolean; trust: "owner" | "untrusted"; files: boolean };

type MenuPoint = { x: number; y: number };
const AGENT_LIST_CLASS = "*:data-[slot=scroll-area-viewport]:max-h-72";

/** The key held with a click or Return that adds or takes away an agent instead of picking it alone: ⌘ on a Mac, Ctrl elsewhere. */
const held = (e: { metaKey: boolean; ctrlKey: boolean }) => (macKeys() ? e.metaKey : e.ctrlKey);

/**
 * Which agents the side bar shows (`scope`, none for all of them), or a single agent picked elsewhere
 * (such as the Empty draft welcome card). One mutualized `Popover > Command` for every caller; feature
 * flags toggle search (`searchable`), activity dots (`showActivity`), multi-select + "All agents"
 * (`multiple`), and the "New agent…" footer (`showNewAgent`) — all default to `true` for the side bar.
 */
export function AgentPicker({ agents, peerAgents, scope, standing, tileStatus, onPick, onPickPeer, onToggle, onMenu, onNewAgent, onAddPeer, onContextMenu, onClosed, returnFocus = true, open, onOpenChange, searchable = true, showActivity = true, multiple = true, showNewAgent = true, variant = "sidebar", noDrag, trigger, tooltip, side, align = "start", children }: { agents: PickerAgent[]; peerAgents?: PickerPeerAgent[]; scope: string[]; standing?: (id: string) => Standing | undefined; tileStatus?: (id: string) => TileStatus; onPick: (scope: string[]) => void; onPickPeer?: (entry: PickerPeerAgent) => void; onToggle?: (id: string) => void; onMenu?: (id: string, where?: MenuPoint) => void; onNewAgent?: () => void; onAddPeer?: () => void; onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void; onClosed?: () => void; returnFocus?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; searchable?: boolean; showActivity?: boolean; multiple?: boolean; showNewAgent?: boolean; variant?: "sidebar" | "outline"; noDrag?: boolean; trigger?: ReactElement; tooltip?: ReactNode; side?: "top" | "bottom" | "left" | "right"; align?: "start" | "center" | "end"; children?: (close: () => void) => ReactNode }) {
	const [own, setOwn] = useState(false);
	const shown = open ?? own;
	const show = (to: boolean) => (onOpenChange ? onOpenChange(to) : setOwn(to));
	const close = () => show(false);
	const find = useRef<HTMLInputElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const peerAsPicker = (p: PickerPeerAgent): PickerAgent => ({ id: p.target, description: remoteAgentAbout(p.target), model: computerName(p.peer) });
	const picked = scope.flatMap((id) => {
		const local = agents.find((a) => a.id === id);
		if (local) return [local];
		const peer = peerAgents?.find((p) => p.target === id);
		if (peer) return [peerAsPicker(peer)];
		return id.includes("@") ? [{ id }] : [];
	});
	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const menu = onMenu && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"));
		if (!menu && e.key !== "Enter") return;
		const row = e.currentTarget.querySelector<HTMLElement>("[cmdk-item][aria-selected=true]");
		const id = row?.dataset.agent;
		if (!row || !id) return;
		if (menu) {
			e.preventDefault();
			const at = row.getBoundingClientRect();
			return onMenu(id, { x: at.left, y: at.bottom });
		}
		if (!multiple || !onToggle || !held(e)) return;
		e.preventDefault();
		onToggle(id);
	};
	const tip =
		tooltip ??
		(picked.length === 1
			? [agentName(picked[0].id), picked[0].description || picked[0].model].filter(Boolean).join(" · ")
			: picked.length > 1
				? `${plural(picked.length, "agent")}: ${picked.map((a) => agentName(a.id)).join(", ")}`
				: `All agents (${plural(agents.length, "agent")})`);
	const paused = picked.length === 1 && picked[0].subscriptionsPaused;
	const pausedLabel = paused
		? picked[0].subscriptions && picked[0].schedules
			? "Subscriptions and schedules paused"
			: picked[0].schedules && !picked[0].subscriptions
				? "Schedules paused"
				: "Event subscriptions paused"
		: undefined;
	const ariaLabel = `Agents shown: ${picked.length ? picked.map((a) => agentName(a.id)).join(", ") : "all agents"}. ${pausedLabel ? `${pausedLabel}. ` : ""}Pick others`;
	const shownContent = <Shown picked={picked} />;
	const defaultTrigger =
		variant === "outline" ? (
			<Button
				variant="outline"
				data-slot="agent-picker"
				data-scope={scope.join(" ")}
				className={cn("@container/picker min-w-8 flex-1 shrink justify-center gap-1.5 px-0.5 font-normal", noDrag && "[-webkit-app-region:no-drag]")}
				aria-label={ariaLabel}
				onContextMenu={onContextMenu}
			>
				{shownContent}
				<ChevronsUpDownIcon className="mr-1 hidden size-3.5 shrink-0 text-muted-foreground @[48px]/picker:block" />
			</Button>
		) : (
			<SidebarMenuButton data-slot="agent-picker" data-scope={scope.join(" ")} className="@container/picker min-w-0 flex-1" aria-label={ariaLabel} onContextMenu={onContextMenu}>
				{shownContent}
				<ChevronsUpDownIcon className="hidden text-muted-foreground @[48px]/picker:block" />
			</SidebarMenuButton>
		);
	return (
		// Modal so Base UI's portal backdrop covers the window's drag regions and iframes, letting any click outside close it.
		<Popover modal open={shown} onOpenChange={show} onOpenChangeComplete={(opened) => !opened && onClosed?.()}>
			<HoverTooltip disabled={shown}>
				<TooltipTrigger render={<PopoverTrigger render={trigger ?? defaultTrigger} />} />
				<TooltipContent side={trigger ? undefined : "bottom"}>{tip}{pausedLabel ? ` · ${pausedLabel}` : null}</TooltipContent>
			</HoverTooltip>
			<PopoverContent
				ref={popup}
				side={side}
				align={align}
				className={cn("max-h-(--available-height) max-w-(--available-width) p-0", trigger ? "w-52" : "w-(--anchor-width) min-w-56")}
				initialFocus={searchable ? find : popup}
				finalFocus={returnFocus}
				data-agent-menu=""
			>
				<Command className="h-auto min-h-0 p-0" loop defaultValue={!searchable ? scope[0] : undefined} onKeyDown={onKeyDown}>
					{searchable ? <CommandInput ref={find} placeholder="Find an agent" aria-label="Find an agent" /> : null}
					{/* Keep search fixed. On short screens cmdk scrolls through the agents and actions as one list. */}
					<CommandList className="min-h-0 max-h-none">
						{searchable ? <CommandEmpty>No agent found.</CommandEmpty> : null}
						<ScrollArea data-slot="agent-list" className={cn(SCROLL_LIST_CLASS, children ? "[@media(min-height:800px)]:*:data-[slot=scroll-area-viewport]:max-h-72" : AGENT_LIST_CLASS)}>
							<ScrollContent>
								<CommandGroup heading="Agents">
									{multiple ? (
										<CommandItem value="all agents" data-slot="agent-option" data-checked={scope.length === 0} onSelect={() => (close(), onPick([]))}>
											<Avatar size="sm" className="rounded-[6px] after:rounded-[6px]"><AvatarFallback className="rounded-[6px]"><BotsIcon /></AvatarFallback></Avatar>
											<span className="min-w-0 flex-1 truncate">All agents</span>
										</CommandItem>
									) : null}
									{agents.map((a) => (
										<AgentRow
											key={a.id}
											agent={a}
											standing={showActivity ? standing?.(a.id) : undefined}
											status={showActivity ? (tileStatus ? tileStatus(a.id) : tileStatusOf(standing?.(a.id))) : undefined}
											picked={scope.includes(a.id)}
											onPick={() => (close(), onPick([a.id]))}
											onToggle={multiple && onToggle ? () => onToggle(a.id) : undefined}
											onMenu={onMenu && ((where) => onMenu(a.id, where))}
										/>
									))}
								</CommandGroup>
								{peerAgents && peerAgents.length > 0 ? (
									<>
										<CommandSeparator />
										<CommandGroup heading="Peers">
											{peerAgents.map((p) => (
												<AgentRow
													key={p.target}
													agent={peerAsPicker(p)}
													online={p.online}
													picked={scope.includes(p.target)}
													onPick={() => (close(), onPickPeer ? onPickPeer(p) : onPick([p.target]))}
													onToggle={multiple && onToggle ? () => onToggle(p.target) : undefined}
													onMenu={onMenu && ((where) => onMenu(p.target, where))}
													dataSlot="peer-agent-option"
													peerTarget={p.target}
												/>
											))}
										</CommandGroup>
									</>
								) : null}
							</ScrollContent>
						</ScrollArea>
						{children ? (
							<>
								<CommandSeparator alwaysRender />
								{children(close)}
							</>
						) : null}
						{showNewAgent && (onNewAgent || onAddPeer) ? (
							<>
								<CommandSeparator alwaysRender />
								<CommandGroup forceMount>
									{onNewAgent ? (
										<CommandItem forceMount value="new agent" data-action="new-agent" onSelect={() => (close(), onNewAgent())}>
											<PlusIcon />
											New agent…
										</CommandItem>
									) : null}
									{onAddPeer ? (
										<CommandItem forceMount value="connect a peer" data-action="add-peer" onSelect={() => (close(), onAddPeer())}>
											<Link2Icon />
											Connect a peer…
										</CommandItem>
									) : null}
								</CommandGroup>
							</>
						) : null}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}

/** What the trigger says: all agents, the one picked, or the several picked, on one line. */
function Shown({ picked }: { picked: PickerAgent[] }) {
	if (picked.length === 1) {
		const a = picked[0];
		return (
			<>
				<AgentAvatar agent={a} size="sm" className="@[72px]/picker:ml-1">
					{a.subscriptionsPaused ? <PauseIcon aria-hidden className="absolute -right-0.5 bottom-0 size-3! rounded-full bg-warn-soft fill-current p-0.5 text-warn @[180px]/scope:hidden" /> : null}
				</AgentAvatar>
				<span data-slot="agent-name" className="hidden min-w-0 flex-1 truncate text-left font-medium @[72px]/picker:block">{agentName(a.id)}</span>
			</>
		);
	}
	if (picked.length > 1) return <PickedGroup picked={picked} />;
	return (
		<>
			<Avatar size="sm" className="rounded-[6px] after:rounded-[6px] @[72px]/picker:ml-1"><AvatarFallback className="rounded-[6px]"><BotsIcon /></AvatarFallback></Avatar>
			<span data-slot="agent-name" className="hidden min-w-0 flex-1 truncate text-left font-medium @[72px]/picker:block">All agents</span>
		</>
	);
}

/**
 * Several picked agents as overlapping circles beside their count: every picked agent shows while there is room, and
 * only once space runs out do the excess agents fold into `+X`.
 */
function PickedGroup({ picked }: { picked: PickerAgent[] }) {
	const row = useRef<HTMLSpanElement>(null);
	const label = useRef<HTMLSpanElement>(null);
	const { width } = useResizeObserver({ ref: row as RefObject<HTMLSpanElement> });
	// Re-measure synchronously when the count label's digit count changes (e.g. "9 agents" -> "10 agents").
	const [, setLabelW] = useState(0);
	useLayoutEffect(() => {
		setLabelW(label.current ? Math.ceil(label.current.getBoundingClientRect().width) : 0);
	}, [picked.length]);
	const visible = fittingAvatars(row.current, label.current, width, picked.length);
	const rest = picked.length - visible;
	// Drop the count text when the picker is squeezed so narrow that only the avatars + chevron fit.
	const compact = width !== undefined && width < 88;
	return (
		<span ref={row} className="@container/stack flex min-w-0 flex-1 items-center justify-center gap-1.5 @[72px]/picker:ml-1">
			<Avatar size="sm" className="rounded-[6px] after:rounded-[6px] @[44px]/stack:hidden"><AvatarFallback className="rounded-[6px] text-xs tabular-nums">{picked.length}</AvatarFallback></Avatar>
			<AvatarGroup className="shrink-0 @max-[44px]/stack:hidden">
				{picked.slice(0, visible).map((a) => <AgentAvatar key={a.id} agent={a} size="sm" />)}
				{rest ? <AvatarGroupCount className="rounded-[6px] text-[10px] tabular-nums">{`+${rest}`}</AvatarGroupCount> : null}
			</AvatarGroup>
			<span data-slot="agent-name" className={cn("min-w-0 flex-1 truncate text-left font-medium", compact && "sr-only")}>
				<span ref={label}>{plural(picked.length, "agent")}</span>
			</span>
		</span>
	);
}

/**
 * How many overlapping avatars fit beside the count label (`"N agents"`) in `row`. Always shows both when two agents
 * are picked (one avatar plus `+1` takes the same width as two avatars), and otherwise shows as many as fit before
 * folding the rest into `+X`.
 */
function fittingAvatars(row: HTMLElement | null, label: HTMLElement | null, width: number | undefined, count: number): number {
	if (count <= 2) return count;
	if (width !== undefined && width < 88) return 1;
	const group = row?.querySelector("[data-slot=avatar-group]");
	const first = group?.firstElementChild;
	const second = first?.nextElementSibling;
	if (!row || !label || !width || !(first instanceof HTMLElement) || !(second instanceof HTMLElement)) {
		return Math.min(count, 2);
	}
	const firstRect = first.getBoundingClientRect();
	const avatarW = firstRect.width;
	const step = Math.abs(second.getBoundingClientRect().left - firstRect.left);
	if (!avatarW || step <= 0) return Math.min(count, 2);
	const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
	const labelW = Math.ceil(label.getBoundingClientRect().width);
	const avail = width - labelW - gap;
	if (avatarW + (count - 1) * step <= avail) return count;
	const slots = Math.floor((avail - avatarW) / step) + 1;
	return Math.max(1, Math.min(count - 2, slots - 1));
}

/**
 * An agent in the picker. When `onToggle` is given, its trailing button, a check box (a plus is a new thing
 * everywhere in the side bar, never this), adds it to what the side bar shows or takes it away, without closing
 * the picker: shown where the row is hovered or highlighted, and always on a touch screen, where it takes the
 * place of the stock check. It is no stop of the Tab key, and keeps the keyboard in the field, so that cmdk's
 * keys work on.
 */
function AgentRow({ agent, standing, status, online, picked, onPick, onToggle, onMenu, dataSlot = "agent-option", peerTarget }: { agent: PickerAgent; standing?: Standing; status?: TileStatus; online?: boolean; picked: boolean; onPick: () => void; onToggle?: () => void; onMenu?: (where?: MenuPoint) => void; dataSlot?: string; peerTarget?: string }) {
	const [over, setOver] = useState(false);
	const inList = remoteAgentInList(agent.id);
	const label = picked ? `Stop showing ${agentName(agent.id)}` : `Show ${agentName(agent.id)} too`;
	const toggle = (e: MouseEvent) => (e.stopPropagation(), onToggle?.());
	return (
		<CommandItem
			value={agent.id}
			keywords={[agentName(agent.id)]}
			data-slot={dataSlot}
			data-agent={agent.id}
			data-peer-target={peerTarget}
			data-standing={standing}
			data-checked={picked}
			onSelect={onPick}
			// cmdk takes the row's click for itself: with the key held, it is caught on the way down.
			onClickCapture={onToggle ? (e) => held(e) && !(e.target as Element).closest("button") && toggle(e) : undefined}
			onContextMenu={onMenu && ((e) => (e.preventDefault(), onMenu()))}
			className={cn("group/tile", onToggle && "hover:*:[svg]:last:hidden data-selected:*:[svg]:last:hidden pointer-coarse:*:[svg]:last:hidden [@media(hover:none)]:*:[svg]:last:hidden")}
		>
			<AgentAvatar agent={agent} size="sm">
				{status ? <TileBadges status={status} size="sm" ringClass="ring-popover" /> : null}
			</AgentAvatar>
			<span className="min-w-0 flex-1 truncate">
				{inList?.title ?? agentName(agent.id)}
				{inList?.computer ? <span className="text-muted-foreground"> · {inList.computer}</span> : null}
			</span>
			{online !== undefined ? (
				<span
					aria-label={online ? "Online" : "Offline"}
					className={cn("size-2 shrink-0 rounded-full", online ? "bg-emerald-500" : "bg-muted-foreground/40")}
				/>
			) : null}
			{onMenu ? (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={`More for ${agentName(agent.id)}`}
					aria-haspopup="menu"
					className="hidden group-hover/command-item:inline-flex group-data-selected/command-item:inline-flex focus-visible:inline-flex pointer-coarse:inline-flex [@media(hover:none)]:inline-flex"
					onPointerDown={(e) => e.preventDefault()}
					onKeyDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						const at = e.currentTarget.getBoundingClientRect();
						onMenu({ x: at.left, y: at.bottom });
					}}
				><EllipsisIcon /></Button>
			) : null}
			{onToggle ? (
				<Button
					variant={over ? "outline" : "ghost"}
					size="icon-xs"
					tabIndex={-1}
					aria-label={label}
					data-scope-toggle={agent.id}
					className="hidden group-hover/command-item:inline-flex group-data-selected/command-item:inline-flex pointer-coarse:inline-flex [@media(hover:none)]:inline-flex"
					onPointerEnter={() => setOver(true)}
					onPointerLeave={() => setOver(false)}
					onPointerDown={(e) => e.preventDefault()}
					onClick={toggle}
				>
					{picked ? <SquareCheckIcon /> : <SquareIcon />}
				</Button>
			) : null}
		</CommandItem>
	);
}
