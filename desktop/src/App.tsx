// The window: the list of agents and conversations at the side, the tabs along the top, one
// conversation in the middle with its panel, and whatever lies over them for a moment (a list
// to pick from, a question, the palette).
import { AppWindowIcon, ArrowUpIcon, AudioLinesIcon, BookOpenIcon, CodeXmlIcon, DownloadIcon, HourglassIcon, LayoutGridIcon, RadioIcon, RotateCwIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsUpDownIcon, LaptopIcon, ServerIcon, ExternalLinkIcon, FolderIcon, FolderTreeIcon, ListIcon, MenuIcon, MessageSquareIcon, PlusIcon, SettingsIcon, StarIcon, TerminalSquareIcon, TriangleAlertIcon, UnplugIcon, Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { useMediaQuery, useResizeObserver } from "usehooks-ts";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Field, FieldGroup } from "@/components/ui/field";
import { Component, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "cn";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { api, bytesOf, type Notice } from "./api.ts";
import { bridge } from "./bridge.ts";
import { CodePanel } from "./CodePanel.tsx";
import { COMMANDS } from "./commands.ts";
import { TabMenu, type TabMenuAction } from "@/components/tab-menu";
import { InlineSoundBars } from "@/components/inline-meter";
import { Conversation, ConversationSkeleton } from "./Conversation.tsx";
import { ReadAloudInlineBars } from "@/components/read-aloud-control";
import { readAloud, type ReadAloudSnapshot } from "./read-aloud.ts";
import { GuestConversation } from "./GuestConversation.tsx";
import { LiveShareTab } from "./LiveShareTab.tsx";
import { Events } from "./Events.tsx";
import { type Beside, BROWSER_AUDIO, PANE, paneOf, ROOM, store, type UpdatePhase, useModel, useSignal } from "./model.ts";
import * as dock from "./dock.ts";
import { ViewAside } from "./View.tsx";
import { Breakable, MachineList, NewAgent, Settings, ThingDialog } from "./Settings.tsx";
import { HomeFiles } from "./HomeFiles.tsx";
import { Manual } from "./Manual.tsx";
import { computerWord, firstScreen, isLocalHome, isPaired, isPeerHost, localHomeOf, noMachineSaid, peerHostOf } from "./machines.ts";
import { AttentionDrawer, AttentionTrigger } from "./Attention.tsx";
import { Palette } from "./Palette.tsx";
import { QuickAskDialog } from "./QuickAskDialog.tsx";
import { PairConfirm } from "./Pairing.tsx";
import { PickDialog } from "./PickDialog.tsx";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PublishDialog } from "./PublishDialog.tsx";
import { ShareDialog, type ShareConversationOption } from "./ShareDialog.tsx";
import { macKeys, newApp, shortcut, tilde, until } from "./text.ts";
import { comboboxFilter } from "./search.ts";
import { type NavEntry, type NavHistoryItem, navShortcut } from "./nav-history.ts";
import { LABELS } from "./settings-index.ts";
import { onPick } from "./lists.tsx";
import { Logo } from "@/components/logo";
import { ConversationPreviewHoverHost } from "@/components/conversation-preview";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { ActivityRow, TileBadges } from "@/components/activity-row";
import { EMPTY_TILE_STATUS, type TileStatus } from "@/standing";
import { hasTileStatus, StatusSurfaceActive, useOffscreenCalling, useStatusIndicator } from "./status-visibility.tsx";
import { WhatsNew } from "@/components/whats-new";
import { LensHeader, SidebarActivity } from "./sidebar/header.tsx";
import { FAVORITES_RAIL_WIDTH, FavoritesRail } from "./sidebar/favorites-rail.tsx";
import { LENS_VIEW, Title } from "./sidebar/index.tsx";
import { WorkItems } from "./sidebar/work.tsx";
import { AutomationItems } from "./sidebar/automations.tsx";
import { ROW_ACTION } from "./sidebar/rows.tsx";
import { StatusMark } from "@/components/status-mark";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Sidebar as SidebarRoot, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { applyMobileSidebarState, nextSidebarCycleState, SidebarCycleButton } from "@/components/sidebar-toggle";
import { useAnimatedPresence } from "@/hooks/use-animated-presence";
import { useIsMobile } from "@/hooks/use-mobile";
import { Pulse } from "@/components/pulse";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { SideSheet } from "@/components/side-sheet";
import { Printed } from "@/components/printed";

// Pieces of the frame drawn the same in several places.
const DOT = "size-2 flex-none rounded-full";

// ---- before pine answers -----------------------------------------------------------------------------

/** The first screen's frame: stock Empty in a ScrollArea that moves the window. */
function GateFrame({ children, ...props }: { children: React.ReactNode; "data-slot"?: string }) {
	return (
		<ScrollArea className="m-1.5 min-h-0 min-w-0 flex-1 rounded-xl border bg-background text-sm [-webkit-app-region:drag] *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent className="flex min-h-full flex-col">
				<Empty className="min-h-full [-webkit-app-region:no-drag]" {...props}>
					{children}
				</Empty>
			</ScrollContent>
		</ScrollArea>
	);
}

/**
 * Before the bridge has said what it is (`stateRead`), the screen to come is not known yet: the logo every screen has,
 * then skeletons where that screen's parts come, so that it takes their place without a jump. A bridge with no machine
 * of its own (the web client's, the mobile app's) is known by a function only it has (`trustHostKey`): its first screen
 * is how to pair, a column of blocks, drawn as stock Skeletons in a stock Card like the pairing view's. The app on a
 * computer comes to its own pine's wait ("Starting pine", "Loading your agents…"): a title, nothing under it.
 */
function GateSkeleton() {
	const elsewhere = typeof bridge.trustHostKey === "function";
	return (
		<GateFrame data-slot="gate-skeleton">
			<EmptyHeader className="w-full">
				<EmptyMedia>
					<Logo className="size-9" />
				</EmptyMedia>
				<Skeleton className="h-5 w-64 max-w-full" />
			</EmptyHeader>
			{elsewhere ? (
				<EmptyContent>
					{/* The pairing view's column, as a browser on a computer draws it: the app's button and its line, the card, the way to SSH. */}
					<FieldGroup>
						<Field>
							<Skeleton className="h-8 w-full" />
							<Skeleton className="h-4 w-full" />
							<Skeleton className="h-4 w-2/3" />
						</Field>
						<Card size="sm">
							<CardHeader>
								<Skeleton className="h-5 w-1/2" />
								<Skeleton className="h-4 w-full" />
								<Skeleton className="h-4 w-full" />
								<Skeleton className="h-4 w-1/3" />
							</CardHeader>
							<CardContent className="flex flex-col gap-2">
								<Skeleton className="h-4 w-3/4" />
								<Skeleton className="h-4 w-full" />
								<Skeleton className="h-4 w-1/2" />
							</CardContent>
							<CardFooter>
								<Skeleton className="h-7 w-36" />
							</CardFooter>
						</Card>
						<Skeleton className="h-7 w-56 self-center" />
					</FieldGroup>
				</EmptyContent>
			) : null}
		</GateFrame>
	);
}

export function Gate() {
	const s = useModel(store);
	if (!s.stateRead) return <GateSkeleton />;
	const state = s.service;
	const host = state.host;
	const key = s.keyToTrust;
	// With no local machine the machines are the only way to a pine: added, chosen or forgotten here,
	// also while one is being reached (that can take a minute), to switch to another.
	// One column of blocks (a list, a card, a section), the stock FieldGroup's gap between any two, as on a Settings page;
	// its text wraps as text does, not balanced like the centred header's.
	const machines = s.local ? null : (
		<FieldGroup className="text-start text-pretty" data-slot="gate-machines">
			<MachineList gate />
		</FieldGroup>
	);
	// The way back from the SSH view to pairing, above the header it changes, as a Settings page has its way back above its title:
	// at the start of the column, on the edge the cards below start on.
	const back = !s.local && s.machinesShown.back ? (
		<Button variant="ghost" size="sm" className="self-start" data-slot="back-to-pairing" onClick={() => s.showMachines("pair")}>
			<ChevronLeftIcon data-icon="inline-start" />
			Back to pairing
		</Button>
	) : null;
	type Screen = [React.ReactNode, React.ReactNode, React.ReactNode];
	// A machine by the name the owner sees: a paired computer or local home by its name, never its id; user@host as written, in mono.
	const paired = host ? isPaired(host) : false;
	const localHome = isLocalHome(host);
	// The button back to this computer's pine, in the desktop app: "Use this Mac" on macOS.
	const useHere = `Use this ${computerWord(s.platform)}`;
	const named = host ? paired || localHome || s.prefs.names?.[host] ? <span>{s.nameOf(host)}</span> : <span className="font-mono"><Breakable host={host} /></span> : null;
	// Reaching another machine's pine and loading its agents are one wait: one screen, only what it says changes.
	const connecting = (about: string): Screen => [
		<>Connecting to {named}</>,
		about,
		<div key="s" className="flex w-full flex-col items-center gap-4">
			<div className="flex items-center gap-2"><Pulse label="Loading" />{s.local ? <Button variant="outline" onClick={() => void s.useMachine()}>{useHere}</Button> : null}</div>
			{machines}
		</div>,
	];
	// A pairing link being paired with (the web client's): the four digits the computer shows too, once it showed them.
	const pairing = firstScreen(state, s.device);
	// The sentence under the title follows the view shown, never the emptiness of the list (machines.ts).
	const said = state.status === "error" ? noMachineSaid(state, s.machinesShown.view, s.pairFailed) : undefined;
	const pairFirst = state.status === "error" && said === undefined && !s.prefs.hosts.length;
	// Some bridges include the fingerprint in their explanation. Keep the exact message and mark that copy.
	const fingerprintAt = key && said ? said.indexOf(key.fingerprint) : -1;
	const fingerprint = key ? <code className="text-xs break-all select-text" data-slot="host-key-fingerprint">{key.fingerprint}</code> : null;
	const [title, about, actions]: Screen = pairing
		? [
				pairing.title,
				pairing.about,
				<div key="p" className="flex w-full flex-col items-center gap-4">
					{pairing.code ? <span className="font-mono text-4xl font-semibold tracking-widest select-text" data-slot="pairing-code">{pairing.code}</span> : null}
					<Pulse label="Loading" />
					{/* A pairing started from the owner's hand can be ended from here; the web client's has no way to. */}
					{s.canCancelPair ? <Button variant="outline" data-slot="cancel-pairing" onClick={() => void s.cancelPair()}>Cancel</Button> : null}
				</div>,
			]
		: state.status === "starting"
			? host
				? connecting(localHome ? "Looking for a running pine, or starting one…" : paired ? `Reaching ${s.nameOf(host)}, then the pine there…` : "Reaching pine on that machine over SSH, or starting it there…")
				: ["Starting pine", "Looking for a running pine, or starting one…", <Pulse label="Loading" key="s" />]
			: state.status === "error" && state.kind === "no-home" && (!host || !s.local)
				? [
						// No home yet: this computer's is made without a question (setUp in model.ts), and what pine init says is shown as it comes.
						s.initRunning ? "Setting up pine" : "pine is not ready yet",
						s.local
							? `pine keeps your agents, their workspaces and your settings in a home folder (${s.prefs.home ?? s.home ?? "~/.pine"}). Setup copies the example home and downloads the browser that the web tools use (about 600 MB, one time).`
							: "There is no pine home on that machine yet. Run pine init there, then try again.",
						<>
							{s.initLines.length ? <Printed sm className="w-full text-start text-wrap" text={s.initLines.slice(-40).join("\n")} /> : null}
							{s.initRunning ? <Pulse label="Loading" data-gate="setting-up" /> : <Button variant="outline" data-action="retry" onClick={() => void bridge.retry()}>Try again</Button>}
						</>,
					]
				: state.status === "error"
					? [
							state.kind === "no-node" ? "pine needs Node" : state.kind === "no-pine" ? "pine is not installed" : state.kind === "ssh" ? (host ? paired ? <>Could not reach {named}</> : <>Could not reach {named} over SSH</> : s.pairFailed ? "Pairing failed" : pairFirst ? `Pair this ${s.device} with your computer` : "Choose a machine") : host ? <>pine on {named} did not start</> : "pine did not start",
							// No machine in use in the pairing view: the list's three lines say how, once.
							said && key && fingerprintAt >= 0 ? <>{said.slice(0, fingerprintAt)}{fingerprint}{said.slice(fingerprintAt + key.fingerprint.length)}</> : said,
							<div key="b" className="flex w-full flex-col items-center gap-4">
								{fingerprintAt < 0 ? fingerprint : null}
								{/* Only a row with a button in it: an empty one would still take a gap above the machines. */}
								{key || host || s.local || state.kind === "no-node" ? (
									<div className="flex flex-wrap items-center justify-center gap-2">
										{key ? <Button data-slot="trust-host-key" onClick={() => void s.trustHostKey(key)}>Trust this key</Button> : null}
										{host || s.local ? <Button variant={key ? "outline" : "default"} onClick={() => void bridge.retry()}>Try again</Button> : null}
										{state.kind === "no-node" ? <Button variant="outline" onClick={() => void bridge.open("https://nodejs.org")}>nodejs.org</Button> : null}
										{host && s.local ? <Button variant="outline" onClick={() => void s.useMachine()}>{useHere}</Button> : null}
									</div>
								) : null}
								{machines}
							</div>,
						]
					: s.loadError
						? // The pine answered and its agents could not be loaded: said, with a way to ask again, never a wait that does not end.
							[
								host ? <>Could not load the agents on {named}</> : "Could not load your agents",
								s.loadError,
								<div key="l" className="flex w-full flex-col items-center gap-4">
									<div className="flex items-center gap-2">
										<Button data-slot="gate-reload" onClick={() => void s.reload()}>Try again</Button>
										{host && s.local ? <Button variant="outline" onClick={() => void s.useMachine()}>{useHere}</Button> : null}
									</div>
									{machines}
								</div>,
							]
						: host
							? // Another machine's pine answered and its agents are being asked for over SSH.
								connecting("Loading the agents…")
							: ["Loading your agents…", "", <Pulse label="Loading" key="s" />];
	// Before pine answers there is nothing to show yet: stock Empty, in a frame that moves the window.
	return (
		<GateFrame>
			{/* As wide as the column under it (both stop at the stock max-w-sm), so that its way back starts where the cards do. */}
			<EmptyHeader className="w-full">
				{back}
				<EmptyMedia>
					<Logo className="size-9" />
				</EmptyMedia>
				{/* A long host (a Tailscale Funnel name and its port) wraps instead of spilling past the card. */}
				<EmptyTitle className="max-w-full wrap-anywhere">{title}</EmptyTitle>
				{/* A host key's fingerprint is one long word: it breaks anywhere, or it overflows its centered line on a phone. */}
				{about ? <EmptyDescription className="wrap-anywhere select-text">{about}</EmptyDescription> : null}
			</EmptyHeader>
			<EmptyContent>{actions}</EmptyContent>
		</GateFrame>
	);
}

// ---- the side ----------------------------------------------------------------------------------------
export { AgentConversations, ConversationRow } from "./sidebar/index.tsx";

/** Scrollable sidebar list column shared by the wide animated desktop shell, the mobile sheet, and Storybook. */
function SidebarColumnContent() {
	const s = useModel(store);
	const update = s.updatePhase;
	const older = s.service.status === "ready" && s.service.olderThan ? s.service : undefined;
	const { Body } = LENS_VIEW[s.lens];
	const sideScroll = useRef<HTMLDivElement>(null);
	const sideRestored = useRef(false);
	useEffect(() => {
		// Skip while connecting skeletons are shown so we do not save scroll position 0 over the restored offset.
		if (!s.opened) {
			sideRestored.current = false;
			return;
		}
		const root = sideScroll.current;
		const view = root?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
		if (!view) return;
		let interacted = false;
		const markInteracted = () => {
			interacted = true;
			sideRestored.current = true;
		};
		const tryRestore = () => {
			if (sideRestored.current || interacted) return;
			const want = store.scrollOf("sidebar");
			if (want <= 0) {
				if (store.opened) sideRestored.current = true;
				return;
			}
			const max = view.scrollHeight - view.clientHeight;
			if (max >= want) {
				view.scrollTop = want;
				sideRestored.current = true;
			} else if (max > 0) {
				view.scrollTop = max;
			}
		};
		const onScroll = () => {
			if (!sideRestored.current && !interacted) return;
			store.setScroll("sidebar", view.scrollTop);
		};
		tryRestore();
		const target = view.firstElementChild;
		const ro = typeof ResizeObserver !== "undefined" && target ? new ResizeObserver(tryRestore) : undefined;
		if (ro && target) ro.observe(target);
		const giveUp = setTimeout(() => {
			tryRestore();
			sideRestored.current = true;
			ro?.disconnect();
		}, 1500);
		view.addEventListener("scroll", onScroll, { passive: true });
		view.addEventListener("wheel", markInteracted, { passive: true });
		view.addEventListener("pointerdown", markInteracted, { passive: true });
		view.addEventListener("touchstart", markInteracted, { passive: true });
		view.addEventListener("keydown", markInteracted, { passive: true });
		return () => {
			clearTimeout(giveUp);
			ro?.disconnect();
			view.removeEventListener("scroll", onScroll);
			view.removeEventListener("wheel", markInteracted);
			view.removeEventListener("pointerdown", markInteracted);
			view.removeEventListener("touchstart", markInteracted);
			view.removeEventListener("keydown", markInteracted);
		};
	}, [s.opened, s.agents.length, s.conversations.size]);
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<SidebarHeader className="pt-0">
				<LensHeader />
			</SidebarHeader>
			<SidebarContent ref={sideScroll}>
				<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade *:data-[slot=scroll-area-scrollbar]:pointer-events-none *:data-[slot=scroll-area-scrollbar]:opacity-0 *:data-[slot=scroll-area-scrollbar]:transition-opacity *:data-[slot=scroll-area-scrollbar]:data-hovering:pointer-events-auto *:data-[slot=scroll-area-scrollbar]:data-hovering:opacity-100 *:data-[slot=scroll-area-scrollbar]:data-scrolling:pointer-events-auto *:data-[slot=scroll-area-scrollbar]:data-scrolling:opacity-100">
					<ScrollContent><Body /></ScrollContent>
				</ScrollArea>
			</SidebarContent>
			<SidebarFooter className="gap-0">
				<SidebarMenu>
					{update ? <SidebarMenuItem><UpdateButton update={update} /></SidebarMenuItem> : null}
					{older ? (
						<SidebarMenuItem data-notice="older-pine">
							<HoverTooltip><TooltipTrigger render={<SidebarMenuButton onClick={() => s.openSettings("general")} />}><TriangleAlertIcon /><span className="min-w-0 flex-1 truncate">An older pine is running</span></TooltipTrigger><TooltipContent>{`This app is attached to pine ${older.version}, which is older than the pine it ships with (${older.olderThan}). Restart pine on the newer version. Settings › General explains how.`}</TooltipContent></HoverTooltip>
						</SidebarMenuItem>
					) : null}
					<Machines />
				</SidebarMenu>
			</SidebarFooter>
		</div>
	);
}

export function Sidebar() {
	const s = useModel(store);
	const { isMobile, openMobile } = useSidebar();
	const calling = useOffscreenCalling(s.activity(), (id) => s.agentActiveSessions(id));
	const header = useRef<HTMLDivElement>(null);
	// On a Mac the sheet has a free edge on the right. In a column, activity sits beside the header controls.
	const hintRight = isMobile && s.platform === "darwin" && calling.length > 0;
	const activity = <SidebarActivity calling={calling} onOpenCalling={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} hintRight={hintRight} noDrag={!isMobile} />;
	const railOpen = s.favoritesRail;
	const railPresence = useAnimatedPresence(railOpen, 220, isMobile ? "opacity" : "width");
	const sheetActive = !isMobile || openMobile;
	if (isMobile) {
		const railBg = s.translucent ? "bg-sidebar" : "bg-muted";
		return (
			<SidebarRoot
				collapsible="offcanvas"
				className="w-full min-w-0 bg-transparent text-sm"
			>
				{/* Two-layer mobile Sheet: left 52px rail column matches the standalone rail pixel-for-pixel and
				    stays completely stationary when opening/closing the Sheet with the rail already active, while
				    only the right 284px drawer slides out from behind its right edge (zero duplicate-rail ghosting). */}
				<div className="relative flex h-full min-h-0 w-full">
					<div
						data-slot="mobile-sidebar-lead"
						data-rail-state={railPresence.shown ? "open" : "closed"}
						className="absolute top-2.5 left-window-buttons z-20 flex h-8 items-center"
					>
						<SidebarCycleButton tooltipSide="bottom" tooltipAlign="start" />
					</div>
					<div
						data-slot="mobile-sidebar-rail-col"
						className="relative z-10 flex h-full w-[52px] flex-none flex-col"
					>
						{/* Stop the static top-bar cap at 38px (right after the 28px toggle at x=8..36px) so it
						    never slices TitleBar's HistoryNav Back chevron (x=40..64px) while the drawer closes. */}
						<div className={cn("h-12 w-[38px] flex-none", railBg)} />
						<div
							data-slot="favorites-rail-shell"
							data-rail-mobile-sheet=""
							data-state={railPresence.shown ? "open" : "closed"}
							inert={!railOpen ? true : undefined}
							className={cn("flex min-h-0 w-[52px] flex-1 overflow-x-clip", railBg)}
						>
							{railPresence.mounted ? (
								<div
									data-slot="favorites-rail-inner"
									data-state={railPresence.shown ? "open" : "closed"}
									className="flex min-h-0 w-[52px] flex-none"
									onTransitionEnd={railPresence.onTransitionEnd}
								>
									<StatusSurfaceActive value={sheetActive && railOpen}>
										<FavoritesRail mobile />
									</StatusSurfaceActive>
								</div>
							) : null}
						</div>
					</div>
					<div
						data-slot="mobile-sidebar-drawer-clip"
						className="flex min-h-0 min-w-0 flex-1"
					>
						<div
							data-slot="mobile-sidebar-drawer"
							className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col border-r border-border bg-sidebar shadow-lg"
						>
							{/* Seamlessly completes the 52px rail top cap (x=38..52px) while open, and slides away
							    with the drawer so HistoryNav's Back chevron uncovers intact during 2->3 / 3->2. */}
							{railPresence.shown ? <div aria-hidden className={cn("pointer-events-none absolute top-0 -left-[14px] h-12 w-[14px]", railBg)} /> : null}
							<SidebarHeader
								ref={header}
								className={cn(
									"h-12 flex-none flex-row items-center gap-1 pt-2.5 pr-2 pb-1.5",
									railPresence.shown
										? "pl-[max(0.5rem,calc(var(--spacing-window-buttons)+2.25rem-52px))]"
										: "pl-[calc(var(--spacing-window-buttons)+2.25rem)]",
								)}
							>
								{activity}
							</SidebarHeader>
							<div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", railPresence.shown && "border-l border-l-line-soft/80")}>
								<StatusSurfaceActive value={sheetActive}>
									<SidebarColumnContent />
								</StatusSurfaceActive>
							</div>
						</div>
					</div>
				</div>
			</SidebarRoot>
		);
	}
	return (
		<SidebarRoot
			collapsible="none"
			className="w-full min-w-0 bg-transparent text-sm"
		>
			{/* Shared 48px drag bar across both the favorites rail and the sidebar list: the two-line toggle button
			    stays anchored right beside the macOS window buttons so all four cycle clicks happen in place. */}
			<SidebarHeader ref={header} className="h-12 flex-none flex-row items-center gap-1 pt-2.5 pr-2 pb-1.5 pl-window-buttons [-webkit-app-region:drag]">
				<SidebarCycleButton className="[-webkit-app-region:no-drag]" tooltipSide="bottom" tooltipAlign="start" />
				<HistoryNav noDrag />
				{activity}
			</SidebarHeader>
			<div className="flex min-h-0 min-w-0 flex-1">
				<div
					data-slot="favorites-rail-shell"
					data-state={railPresence.shown ? "open" : "closed"}
					inert={!railOpen ? true : undefined}
					style={{ width: railPresence.shown ? FAVORITES_RAIL_WIDTH : 0 }}
					className="flex min-h-0 flex-none overflow-x-clip"
					onTransitionEnd={railPresence.onTransitionEnd}
				>
					{railPresence.mounted ? (
						<div
							data-slot="favorites-rail-inner"
							data-state={railPresence.shown ? "open" : "closed"}
							className="flex min-h-0 w-[52px] flex-none"
						>
							<StatusSurfaceActive value={sheetActive && railOpen}>
								<FavoritesRail />
							</StatusSurfaceActive>
						</div>
					) : null}
				</div>
				<StatusSurfaceActive value={sheetActive}>
					<SidebarColumnContent />
				</StatusSurfaceActive>
			</div>
		</SidebarRoot>
	);
}

/**
 * The side bar foot's list of machines (`Machines`): switch this window's environment, or open any
 * environment in a new window (CmdOrCtrl-click or the row's own button).
 */
function MachineMenuContent({ side, align, close }: { side: "top" | "bottom"; align?: "start" | "end"; close: () => void }) {
	const s = useModel(store);
	const state = s.service;
	const here = `This ${computerWord(s.platform)}`;
	const openNewRef = useRef(false);
	const iconFor = (host?: string) => (isLocalHome(host) ? <FolderIcon /> : host?.startsWith("wsl:") ? <TerminalSquareIcon /> : host && !isPaired(host) ? <ServerIcon /> : <LaptopIcon />);
	const onPick = (host: string) => {
		if (openNewRef.current) {
			openNewRef.current = false;
			return;
		}
		void s.useMachine(host || undefined);
	};
	const renderRow = (host: string | undefined, label: string, hint?: string) => (
		<div key={host ?? ""} className="flex items-center gap-0.5">
			<DropdownMenuRadioItem
				value={host ?? ""}
				closeOnClick
				data-host={host}
				title={hint}
				className="min-w-0 flex-1"
				onClick={(e) => {
					if (s.canOpenWindow && (e.metaKey || e.ctrlKey)) {
						openNewRef.current = true;
						queueMicrotask(() => {
							openNewRef.current = false;
						});
						void s.openMachineWindow(host);
					}
				}}
			>
				{iconFor(host)}
				<span className="min-w-0 wrap-anywhere">{label}</span>
			</DropdownMenuRadioItem>
			{s.canOpenWindow ? (
				<Button
					variant="ghost"
					size="icon-xs"
					data-slot="open-in-new-window"
					data-host={host ?? "local"}
					className="flex-none"
					aria-label={`Open ${label} in new window`}
					title={`Open ${label} in new window`}
					onClick={(e) => {
						e.preventDefault();
						e.stopPropagation();
						close();
						void s.openMachineWindow(host);
					}}
				>
					<ExternalLinkIcon />
				</Button>
			) : null}
		</div>
	);
	const runningLocal = s.local ? s.runningLocalDaemons : [];
	// Paired computers reached over P2P (excluding ones already listed via their SSH host).
	const ownerPeers = s.local
		? (s.peersStatus?.peers ?? []).filter((p) => !(p.sshHost && s.prefs.hosts.includes(p.sshHost)))
		: [];
	// Keep the currently selected unsaved local home or peer visible even while offline/reconnecting.
	const activeUnsavedLocal = isLocalHome(state.host) && !s.prefs.hosts.includes(state.host!) && !runningLocal.some((d) => d.host === state.host) ? state.host : undefined;
	const activeExtraPeer =
		isPeerHost(state.host) && !s.prefs.hosts.includes(state.host!) && !ownerPeers.some((p) => peerHostOf(p.name) === state.host) ? state.host : undefined;
	const notice = s.connectionNotice;
	const degraded = Boolean(notice) || (s.opened && (!s.connected || s.reconnectingInPlace));
	const isOffline = notice?.phase === "offline" || s.reconnectingInPlace;
	const hostLabel = notice?.label ?? s.remote ?? (state.host ? s.nameOf(state.host) : undefined);
	const statusHeading = isOffline
		? hostLabel
			? `${hostLabel} offline`
			: "Offline"
		: hostLabel
			? `Reconnecting to ${hostLabel}…`
			: "Reconnecting…";
	return (
		<DropdownMenuContent side={side} align={align} className="min-w-56">
			{degraded ? (
				<>
					<DropdownMenuGroup data-slot="connection-menu-status">
						<DropdownMenuLabel className={cn("flex items-center gap-2 font-medium", isOffline ? "text-destructive" : "text-warn")}>
							{isOffline ? <UnplugIcon aria-hidden="true" className="size-3.5 shrink-0" /> : <Spinner aria-hidden="true" className="size-3.5 shrink-0" />}
							<span className="min-w-0 truncate">{statusHeading}</span>
						</DropdownMenuLabel>
						{isOffline && notice?.detail ? (
							<div className="px-2 pb-1.5 text-xs text-muted-foreground">{notice.detail}</div>
						) : null}
						<DropdownMenuItem data-action="retry-connection" onClick={() => void s.retryConnection()}>
							<RotateCwIcon />
							Retry connection
						</DropdownMenuItem>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
				</>
			) : null}
			<DropdownMenuGroup>
				<DropdownMenuLabel>Use the pine on</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={state.host ?? ""} onValueChange={onPick}>
					{s.local ? renderRow(undefined, here) : null}
					{s.prefs.hosts.map((host) => renderRow(host, s.nameOf(host), isLocalHome(host) ? tilde(localHomeOf(host)!) : undefined))}
					{ownerPeers.map((p) => renderRow(peerHostOf(p.name), p.name, p.online ? "Online" : "Offline"))}
					{activeExtraPeer ? renderRow(activeExtraPeer, s.nameOf(activeExtraPeer)) : null}
					{activeUnsavedLocal ? renderRow(activeUnsavedLocal, s.nameOf(activeUnsavedLocal), tilde(localHomeOf(activeUnsavedLocal)!)) : null}
				</DropdownMenuRadioGroup>
			</DropdownMenuGroup>
			{runningLocal.length ? (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuGroup data-slot="running-local-daemons">
						<DropdownMenuLabel>Running on this {computerWord(s.platform)}</DropdownMenuLabel>
						<DropdownMenuRadioGroup value={state.host ?? ""} onValueChange={onPick}>
							{runningLocal.map((d) => renderRow(d.host, s.nameOf(d.host), tilde(d.home)))}
						</DropdownMenuRadioGroup>
					</DropdownMenuGroup>
				</>
			) : null}
			<DropdownMenuSeparator />
			{/* Back to the list of machines, the one in use kept: only a bridge with no local machine offers it (the web client's). */}
			<DropdownMenuGroup>
				{s.canDisconnect ? <DropdownMenuItem data-slot="disconnect" onClick={() => void s.disconnect()}><UnplugIcon />Disconnect</DropdownMenuItem> : null}
				<DropdownMenuItem onClick={() => s.openSettings("pair")}><SettingsIcon />Pair…</DropdownMenuItem>
			</DropdownMenuGroup>
		</DropdownMenuContent>
	);
}

/**
 * The pine the app uses, at the foot of the side bar: its state and version, and on which machine it
 * runs. A click lists the machines (this one, and those added in Settings > Environments) to use
 * another or open one in a new window, and leads to those settings. Under a bridge with no local
 * machine (`store.local`), only the machines added.
 *
 * Scales with the side bar's width: version alone when very narrow, "pine <version>" in the middle,
 * and the active machine beside it when there is room. Anything that is wrong is shown in full.
 */
function MachineButton() {
	const s = useModel(store);
	const [open, setOpen] = useState(false);
	const state = s.service;
	const notice = s.connectionNotice;
	const localHome = isLocalHome(state.host);
	const on = state.status === "ready" ? state.label : state.host;
	// A paired computer by its name, never its id.
	const reached = state.host && s.nameOf(state.host);
	const inGrace = s.opened && state.status === "ready" && !s.connected && !notice;
	const fine = state.status === "ready" && (s.connected || inGrace) && !notice;
	const joining = state.status === "ready" && !s.connected && !s.opened && Boolean(reached);
	const isOffline = notice?.phase === "offline" || state.status === "error" || (state.status === "ready" && !s.connected && !inGrace && !joining && !reached);
	const hostLabel = notice?.label ?? reached;
	const place = state.host ? (isPaired(state.host) ? (on ?? s.nameOf(state.host)) : s.nameOf(state.host)) : s.local ? `This ${computerWord(s.platform)}` : undefined;
	const text = notice
		? notice.phase === "offline"
			? hostLabel
				? `${hostLabel} offline`
				: "Offline"
			: hostLabel
				? `Reconnecting to ${hostLabel}…`
				: "Reconnecting…"
		: state.status !== "ready"
			? reached
				? state.status === "error"
					? s.reconnectingInPlace
						? `${reached} offline`
						: `cannot reach ${reached}`
					: `connecting to ${reached}`
				: "starting"
			: joining
				? `connecting to ${reached}`
				: !s.connected
					? reached
						? `Reconnecting to ${reached}…`
						: "pine is not responding"
					: `pine${state.version ? ` ${state.version}` : ""} · ${on ?? (state.started ? "started here" : "attached")}`;
	const about =
		state.status === "ready"
			? `${state.home} · ${
					state.host && !localHome
						? isPaired(state.host)
							? `paired with this ${s.device}`
							: `over SSH (${state.host})`
						: state.started
							? "started by this app"
							: localHome
								? "already running on this computer"
								: "already running when the app started"
				}`
			: notice?.detail ?? "";
	return (
		<DropdownMenu
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) void s.refreshLocalDaemons();
			}}
		>
			<DropdownMenuTrigger
				render={
					<SidebarMenuButton
						data-slot="service-status"
						data-phase={notice?.phase}
						data-origin={state.status !== "ready" ? undefined : state.host && !localHome ? "remote" : state.started ? "started" : "attached"}
						title={[text, about].filter(Boolean).join("\n")}
						aria-label={`The pine this app uses: ${text}. Switch to another`}
						className={cn(
							"@container/machine",
							notice && (notice.phase === "offline" ? "bg-destructive/10 text-foreground hover:bg-destructive/15" : "bg-warn-soft text-foreground hover:bg-warn-soft"),
						)}
					/>
				}
			>
				{/* Connected keeps the quiet primary dot aligned with icons above; degraded states switch to dedicated icons (Spinner / UnplugIcon) so they never resemble conversation Pulse dots. */}
				{fine ? (
					<span className="grid size-4 flex-none place-items-center"><span className={cn(DOT, "bg-primary")} /></span>
				) : isOffline ? (
					<UnplugIcon aria-hidden="true" className="text-destructive" />
				) : (
					<Spinner aria-hidden="true" className="text-warn" />
				)}
				<span className="min-w-0 flex-1 truncate">
					{fine ? (
						<>
							{state.version ? (
								<>
									<span className="hidden @[11rem]/machine:inline">pine </span>
									{state.version}
								</>
							) : (
								"pine"
							)}
							{place ? <span className="hidden text-muted-foreground @[14rem]/machine:inline"> {place}</span> : null}
						</>
					) : (
						text
					)}
				</span>
				{notice ? null : <ChevronsUpDownIcon className="text-faint" />}
			</DropdownMenuTrigger>
			<MachineMenuContent side="top" align="start" close={() => setOpen(false)} />
		</DropdownMenu>
	);
}

/**
 * Icon-only connection status button shown beside SidebarTrigger when the sidebar is hidden
 * (collapsed desktop or mobile) and the active connection is degraded. Uses dedicated Lucide icons
 * (amber Spinner / destructive UnplugIcon) to stay distinct from ActivityRow's circular conversation
 * dots, and opens MachineMenuContent directly with Retry connection at the top.
 */
function ConnectionStatusButton() {
	const s = useModel(store);
	const [open, setOpen] = useState(false);
	const notice = s.connectionNotice;
	if (!notice || s.connecting) return null;
	const { phase, label, detail } = notice;
	const isOffline = phase === "offline";
	const heading = isOffline
		? label
			? `${label} offline`
			: "Offline"
		: label
			? `Reconnecting to ${label}…`
			: "Reconnecting…";
	const tip = isOffline && detail ? `${heading} — ${detail}` : heading;
	return (
		<DropdownMenu
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) void s.refreshLocalDaemons();
			}}
		>
			<HoverTooltip disabled={open}>
				<TooltipTrigger
					render={
						<DropdownMenuTrigger
							render={
								<Button
									variant={isOffline ? "destructive" : "ghost"}
									size="icon-sm"
									role="status"
									aria-live="polite"
									data-slot="connection-status"
									data-phase={phase}
									aria-label={`${tip}. Open connection menu`}
									className={cn(
										"shrink-0 [-webkit-app-region:no-drag]",
										!isOffline && "bg-warn-soft text-warn hover:bg-warn-soft hover:text-warn",
									)}
								/>
							}
						/>
					}
				>
					{isOffline ? <UnplugIcon aria-hidden="true" /> : <Spinner aria-hidden="true" />}
				</TooltipTrigger>
				<TooltipContent side="bottom" className="max-w-xs">
					{tip}
				</TooltipContent>
			</HoverTooltip>
			<MachineMenuContent side="bottom" align="start" close={() => setOpen(false)} />
		</DropdownMenu>
	);
}

/**
 * Compact connection indicator for narrow/collapsed windows where the sidebar footer is not visible:
 * names the machine being reached and opens the same machine menu to switch or disconnect.
 */
function ConnectingPill() {
	const s = useModel(store);
	const [open, setOpen] = useState(false);
	const host = s.service.host;
	if (!s.connecting || !host) return null;
	const label = `connecting to ${s.nameOf(host)}`;
	return (
		<DropdownMenu
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) void s.refreshLocalDaemons();
			}}
		>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="xs"
						data-slot="connecting-status"
						aria-label={`${label}. Switch machine`}
						className="min-w-0 shrink gap-1.5 text-muted-foreground [-webkit-app-region:no-drag]"
					/>
				}
			>
				<Spinner aria-hidden="true" data-icon="inline-start" className="text-warn" />
				<span className="truncate">{label}</span>
				<ChevronsUpDownIcon data-icon="inline-end" className="text-faint" />
			</DropdownMenuTrigger>
			<MachineMenuContent side="bottom" align="start" close={() => setOpen(false)} />
		</DropdownMenu>
	);
}

/** The machine as a row of its own at the foot of the side bar. */
export function Machines() {
	const s = useModel(store);
	const notice = s.connectionNotice;
	return (
		<SidebarMenuItem>
			<MachineButton />
			{notice ? (
				<HoverTooltip>
					<TooltipTrigger
						render={
							<SidebarMenuAction
								className={ROW_ACTION}
								data-action="retry-connection"
								aria-label="Retry connection"
								onClick={() => void s.retryConnection()}
							/>
						}
					>
						<RotateCwIcon />
					</TooltipTrigger>
					<TooltipContent side="top">Retry connection</TooltipContent>
				</HoverTooltip>
			) : null}
		</SidebarMenuItem>
	);
}

// ---- the tabs ------------------------------------------------------------------------------------------

const TAB_DRAG_NONCE = Math.random().toString(36).slice(2);
const tabDragOrigin = () => (store.windowId || TAB_DRAG_NONCE).toLowerCase();
/** What a drag of this window's own carries: the item (a tab's id, a pane's name) under a type only this window knows. */
const ownType = () => `application/x-pine-item-${tabDragOrigin()}`;
/**
 * What a drag over a part of the layout would bring: an item of this window ("own"), a tab of another window on this
 * machine's pine that the main process holds ("other"), or nothing it takes. Of another window's drag only that it is a
 * tab can be read here.
 */
const tabDragKind = (e: React.DragEvent): "own" | "other" | undefined =>
	e.dataTransfer.types.includes(ownType()) ? "own" : store.tabDragIn && e.dataTransfer.types.includes("application/x-pine-tab") ? "other" : undefined;
/** Which half of a tab the pointer is over: a tab let go there lands before it or after it. */
const halfOf = (e: React.DragEvent): "before" | "after" => {
	const r = e.currentTarget.getBoundingClientRect();
	return e.clientX < r.left + r.width / 2 ? "before" : "after";
};

/**
 * Something let go on the layout, to go into `group` (before `before`, at its end without one) or into a new group at
 * one of its edges: an item of this window moves there, a tab of another window is asked for and opened there.
 */
function landed(e: React.DragEvent, to: { group: string; before?: string; edge?: dock.Edge; window?: boolean }): void {
	const kind = tabDragKind(e);
	if (!kind) return;
	e.preventDefault();
	store.tookTheDrop();
	if (kind === "other") return void store.dropTab(to);
	const item = e.dataTransfer.getData(ownType());
	if (!item) return;
	if (to.edge && to.window) store.splitWindow(item, to.edge);
	else if (to.edge) store.splitGroup(item, to.group, to.edge);
	else store.putInGroup(item, to.group, to.before);
}

/** What a tab of a pane says: the code panel names the conversation it follows, the view the view in force. */
function PaneLabel({ which }: { which: Beside }) {
	const s = useModel(store);
	const tab = s.codeTab;
	if (which === "view") return <>Views{s.view ? ` · ${s.view}` : null}</>;
	if (tab?.kind === "live-share") {
		const shareId = tab.liveShareId ?? tab.session;
		const share = s.remoteShareOf(shareId);
		const snap = s.liveShareSnapshots.get(shareId) ?? share?.snapshot;
		const title = snap?.title || share?.title || tab.agent;
		return <>Code panel · {title}</>;
	}
	return <>Code panel{tab ? <> · {!s.hasTitle(tab.agent, tab.session) ? tab.agent : <>{tab.agent} · <Title agent={tab.agent} session={tab.session} /></>}</> : null}</>;
}

/** Continuous Read Aloud audio state for a chat tab (local window or matching sibling window). */
function tabAudioState(tab: { kind: string; agent: string; session: string } | undefined, snap: ReadAloudSnapshot): "speaking" | "remote-speaking" | "armed" | undefined {
	if (!tab) return undefined;
	if (snap.continuousTab === tab) return snap.speakingSource === "continuous" ? "speaking" : "armed";
	if ((tab.kind === "chat" || tab.kind === "peer-chat") && snap.remoteOwner && snap.remoteOwner.agent === tab.agent && snap.remoteOwner.session === tab.session) {
		return snap.remoteOwner.speaking ? "remote-speaking" : "armed";
	}
	return undefined;
}

/**
 * What a tab shows of itself: its icon (chat tabs always keep the agent avatar with unified two-corner `TileBadges`,
 * swapping only for active voice bars) and its name. Drawn on the tab and on its line in the tab list.
 */
function TabFace({ item, trackVisibility = false }: { item: string; trackVisibility?: boolean }) {
	const s = store;
	const tab = s.tabOf(item);
	useModel(tab ?? s);
	useModel(BROWSER_AUDIO);
	const speech = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	const iconRef = useRef<HTMLSpanElement>(null);
	const pane = paneOf(item);
	const audio = tab ? tabAudioState(tab, speech) : undefined;
	const browserAudio = tab?.kind === "chat" && !tab.isDraft ? s.browserAudioOf(tab.agent, tab.session) : undefined;
	const isChat = tab?.kind === "chat" || tab?.kind === "peer-chat";
	const isLiveChat = Boolean(tab?.kind === "chat" && !tab.isDraft && s.sessionLiveCount(tab.agent, tab.session) > 0);
	const chatStatus: TileStatus | undefined = isChat && tab
		? {
				...EMPTY_TILE_STATUS,
				waits: s.waits(tab) ? 1 : 0,
				failed: tab.kind === "chat" && s.standing(tab.agent, [tab.session]) === "failed" ? 1 : 0,
				unread: tab.unread ? 1 : 0,
				working: s.isWorking(tab) ? 1 : 0,
				queued: !s.isWorking(tab) && tab.isQueued ? 1 : 0,
				draft: tab.kind === "chat" && tab.hasDraft ? 1 : 0,
				background: tab.kind === "chat" && !s.isWorking(tab) && s.hasWorkingBackground(tab.agent, tab.session) ? 1 : 0,
			}
		: undefined;
	useStatusIndicator(iconRef, {
		agent: isChat && tab ? tab.agent : "",
		sessions: isChat && tab ? [tab.session] : undefined,
		enabled: Boolean(trackVisibility && isChat && tab && !audio && hasTileStatus(chatStatus)),
		observeClosest: "[role=tab]",
	});
	if (!tab && !pane) return null;
	return (
		<>
			<span ref={iconRef} data-slot="tab-icon" className="grid size-5 flex-none place-items-center">
				{!tab ? (
					pane === "code" ? <CodeXmlIcon /> : <LayoutGridIcon />
				) : audio === "speaking" ? (
					<ReadAloudInlineBars loading={speech.speakingPhase === "loading"} stopOnHover={false} className="size-4 text-primary" />
				) : audio === "remote-speaking" ? (
					<InlineSoundBars loading={Boolean(speech.remoteOwner?.loading)} className="size-4 text-primary" />
				) : audio === "armed" ? (
					<Volume2Icon className="size-4 text-primary" />
				) : isChat && chatStatus ? (
					<AgentAvatar agent={s.sidebarAgent(tab.agent) ?? { id: tab.agent }} size="sm" className="data-[size=sm]:size-5">
						<TileBadges status={chatStatus} size="xs" ringClass="ring-background" />
					</AgentAvatar>
				) : s.waits(tab) ? (
					<StatusMark standing="waits" data-waiting="" />
				) : s.isWorking(tab) ? (
					<StatusMark standing="working" />
				) : tab.isQueued ? (
					<StatusMark standing="queued" />
				) : tab.unread ? (
					<StatusMark standing="unread" />
				) : tab.kind === "live-share" ? (
					s.liveShareJoining.has(tab.liveShareId ?? tab.session) ? <Spinner className="size-3.5 text-info" /> : <RadioIcon className="size-3.5 text-info" />
				) : tab.kind === "events" ? (
					<AudioLinesIcon />
				) : tab.kind === "settings" ? (
					<SettingsIcon />
				) : tab.kind === "manual" ? (
					<BookOpenIcon />
				) : tab.kind === "files" ? (
					<FolderTreeIcon />
				) : tab.kind === "view" ? (
					<LayoutGridIcon />
				) : tab.kind === "task" ? (
					<ListIcon />
				) : null}
			</span>
			<span data-slot="tab-name" className={cn("flex-1 truncate", tab?.preview && "italic")}>
				{pane ? <PaneLabel which={pane} /> : tab!.kind === "live-share" ? (() => { const rs = s.remoteShareOf(tab!.liveShareId ?? tab!.session); return rs ? `${rs.hostName} · ${rs.title}` : tab!.agent; })() : tab!.kind === "events" ? "Events" : tab!.kind === "settings" ? "Settings" : tab!.kind === "manual" ? "Manual" : tab!.kind === "files" ? "Files" : tab!.kind === "view" ? <>Views{s.view ? ` · ${s.view}` : null}</> : tab!.kind === "task" ? <>{tab!.agent} #{tab!.task}</> : !s.hasTitle(tab!.agent, tab!.session) ? tab!.agent : <>{tab!.agent} · <Title agent={tab!.agent} session={tab!.session} /></>}
			</span>
			{isLiveChat ? <RadioIcon data-slot="tab-live" aria-label="Live shared conversation" className="size-3! shrink-0 text-info" /> : null}
			{!trackVisibility && browserAudio ? (
				browserAudio.audible ? (
					<Volume2Icon data-slot="tab-audio" aria-label="Browser playing audio" className="size-3! shrink-0 text-info" />
				) : (
					<VolumeXIcon data-slot="tab-audio" data-muted="" aria-label="Browser audio muted" className="size-3! shrink-0 text-muted-foreground" />
				)
			) : null}
		</>
	);
}

/**
 * A tab in a group's row: a tab of the window (a conversation, a task, the events, the settings) or one of the two
 * panes. Clicked, it comes to the front; dragged, it goes before or after another tab, into another group, or to an
 * edge of one, where it gets a group of its own. A conversation's tab can also go to another window, or out of every
 * window into one of its own. For a drop past the last tab (`end`), the row draws the insertion mark.
 */
function DockTab({ item, row, index, end, grouped }: { item: string; row: string[]; index: number; end?: boolean; grouped: boolean }) {
	const s = store;
	const canHover = useCanHover();
	const tab = s.tabOf(item);
	useModel(tab ?? s);
	useModel(BROWSER_AUDIO);
	const pane = paneOf(item);
	const browserAudio = tab?.kind === "chat" && !tab.isDraft ? s.browserAudioOf(tab.agent, tab.session) : undefined;
	const holder = dock.groupHolding(s.dock, item);
	// Where a dragged tab would land: before this one or after it, by the half of it the pointer is over.
	const [over, setDrop] = useState<"before" | "after" | false>(false);
	const drop = over || (end ? "after" : false);
	const focused = holder && holder.id === s.focus && holder.front === item;
	const kept = tab?.kind === "chat" && s.pins.has(tab.key);
	const siblings = tab ? s.siblings(tab) : [];
	if (!tab && !pane) return null;
	const close = () => s.closeItem(item);
	const act = (action: TabMenuAction) => {
		if (action === "close") return close();
		if (action === "split-right" || action === "split-down") return holder && s.splitGroup(item, holder.id, action === "split-right" ? "right" : "bottom");
		if (!tab) return;
		if (action === "keep-open") return s.keepTab(tab);
		if (action === "pin" || action === "unpin") return void s.pin(tab, action === "pin");
		if (action === "move-to-window") return void s.moveTabToNewWindow(tab);
		s.closeTabs(action, tab);
	};
	const splits = grouped && (holder?.items.length ?? 0) > 1;
	const hoverPreview = tab?.kind === "chat" && canHover;
	// The least width is what the tab holds besides its name (the avatar, the gaps, the close button) and a few letters of the
	// name: narrower, what does not shrink spills over the next tab. Past that, the row scrolls.
	// The stock tab, drawn as a div: it holds a button of its own (close), which a button cannot.
	return (
		<TabMenu
			pin={tab?.kind !== "chat" ? undefined : kept ? "unpin" : "pin"}
			preview={Boolean(tab?.preview)}
			moveToWindow={tab?.kind === "chat" && typeof bridge.newWindow === "function"}
			others={siblings.length > 1}
			right={siblings.length > 1 && siblings.at(-1) !== tab}
			closeMany={Boolean(tab)}
			split={splits}
			onAction={act}
			trigger={
				<TabsTrigger
					value={item}
					nativeButton={false}
					render={<div />}
					data-slot={pane ? "pane-tab" : "tab"}
					data-pane={pane}
					data-for={pane === "code" && s.codeTab ? `${s.codeTab.agent}:${s.codeTab.session}` : undefined}
					data-preview-trigger={tab?.kind === "chat" ? "tab" : undefined}
					data-preview={tab?.preview || undefined}
					data-agent={tab?.kind === "chat" ? tab.agent : undefined}
					data-session={tab?.kind === "chat" ? tab.session : undefined}
					data-kind={tab?.kind}
					data-pinned={kept || undefined}
					data-focus={focused || undefined}
					data-drop={drop || undefined}
					className={cn(
						"group/tab group/tile flex-initial justify-start gap-2 px-1 transition-colors after:hidden @max-xs/title:gap-1 @max-xs/title:px-0.5",
						row.length === 1 ? "max-w-55 min-w-0" : "max-w-[min(13.75rem,var(--tab-limit,13.75rem))] min-w-[min(7rem,var(--tab-limit,7rem))]",
						over && !end && "before:absolute before:inset-y-1 before:w-1 before:rounded-full before:bg-primary",
						over && (over === "after" ? index === row.length - 1 ? "before:right-0" : "before:-right-1" : index === 0 ? "before:left-0" : "before:-left-1"),
					)}
					draggable
					onDragStart={(e) => {
						e.dataTransfer.setData(ownType(), item);
						e.dataTransfer.effectAllowed = "copyMove";
						// A conversation's tab can go to another window too: the main process is told, and other windows take it.
						if (tab?.kind === "chat") e.dataTransfer.setData("application/x-pine-tab", JSON.stringify({ window: tabDragOrigin() }));
						if (tab) s.startTabDrag(tab);
						else s.startDrag(item);
					}}
					// Let go where nothing took it, and outside every window, a conversation's tab is torn off into a window of its own.
					onDragEnd={(e) => (tab ? void s.endTabDrag(tab, e.dataTransfer.dropEffect === "none", e.screenX, e.screenY) : s.endDrag())}
					onDragOver={(e) => {
						if (!tabDragKind(e)) return;
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "move";
						setDrop(halfOf(e));
					}}
					onDragLeave={() => setDrop(false)}
					onDrop={(e) => {
						const after = halfOf(e) === "after";
						setDrop(false);
						e.stopPropagation();
						if (holder) landed(e, { group: holder.id, before: after ? row[index + 1] : item });
					}}
					onClick={() => s.front(item)}
					onDoubleClick={() => tab && s.keepTab(tab)}
					onAuxClick={(e) => e.button === 1 && close()}
					title={hoverPreview ? undefined : tab ? (tab.kind === "chat" ? `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}${tab.folder ? ` · ${tab.folder}` : ""}` : tab.kind === "task" ? `task #${tab.task}` : tab.kind) : pane === "code" ? "Code panel: files, changes, terminal, browser and design for the most recent conversation" : "Views: all of pine at a glance"}
				>
					<TabFace item={item} trackVisibility />
					{browserAudio && tab ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-xs"
										draggable={false}
										data-action="mute-browser"
										data-muted={!browserAudio.audible || undefined}
										aria-label={browserAudio.audible ? "Mute browser audio" : "Unmute browser audio"}
										aria-pressed={!browserAudio.audible}
										className={cn(browserAudio.audible ? "text-info hover:text-info" : "text-muted-foreground")}
										onPointerDown={(e) => e.stopPropagation()}
										onMouseDown={(e) => e.stopPropagation()}
										onDoubleClick={(e) => e.stopPropagation()}
										onDragStart={(e) => (e.preventDefault(), e.stopPropagation())}
										onKeyDown={(e) => {
											if (e.key === "Enter" || e.key === " ") e.stopPropagation();
										}}
										onClick={(e) => {
											e.stopPropagation();
											s.toggleConversationBrowserMute(tab.agent, tab.session);
										}}
									/>
								}
							>
								{browserAudio.audible ? <Volume2Icon /> : <VolumeXIcon />}
							</TooltipTrigger>
							<TooltipContent>{browserAudio.audible ? "Mute browser audio" : "Unmute browser audio"}</TooltipContent>
						</HoverTooltip>
					) : null}
					{kept ? <StarIcon className="size-3! shrink-0 fill-current stroke-none text-warn" /> : null}
					{/* No stop of its own: a row of tabs is one stop, and ⌘W closes the tab in front. */}
					<Button variant="ghost" size="icon-xs" tabIndex={-1} data-action="close" aria-label={pane ? `Close the ${pane === "code" ? "code panel" : "view"}` : "Close this tab"} className={cn(canHover && "invisible group-hover/tab:visible group-focus-visible/tab:visible group-aria-selected/tab:visible")} onClick={(e) => (e.stopPropagation(), close())}><XIcon className="size-3" /></Button>
				</TabsTrigger>
			}
		/>
	);
}

/**
 * Toggle button for the conversation's code panel (`⌥⌘B`), sitting beside Attention and the window menu at the right
 * end of the top row. Reflects whether the panel is currently visible via `aria-pressed`.
 */
function CodePanelTrigger({ noDrag }: { noDrag?: boolean }) {
	const s = useModel(store);
	const shown = s.shown("code");
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						data-slot="code-panel-trigger"
						data-toggle="code"
						aria-label="Code panel"
						aria-pressed={shown}
						disabled={!s.codeTab}
						className={cn("shrink-0", noDrag && "[-webkit-app-region:no-drag]")}
						onClick={() => s.toggle("code")}
					/>
				}
			>
				<CodeXmlIcon />
			</TooltipTrigger>
			<TooltipContent side="bottom">
				Code panel
				<Kbd>{shortcut("⌥⌘B")}</Kbd>
			</TooltipContent>
		</HoverTooltip>
	);
}

/**
 * The menu at the right end of the window's top row: view, events and home files, then settings and
 * manual (and off a Mac, where the window has no menu bar, the app's native menus).
 */
function WindowControls() {
	const s = useModel(store);
	const trigger = useRef<HTMLButtonElement>(null);
	const waiting = s.waitingForDaemon;
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger render={<Button ref={trigger} variant="ghost" size="icon-sm" className="shrink-0 [-webkit-app-region:no-drag]" data-slot="window-menu" aria-label="Menu" />} />}>
					<MenuIcon />
				</TooltipTrigger>
				<TooltipContent side="bottom">Menu</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit min-w-52">
				<DropdownMenuGroup>
					{s.hasView ? (
						<DropdownMenuCheckboxItem data-window-menu="view" data-toggle="view" checked={s.shown("view")} closeOnClick onCheckedChange={() => s.toggle("view")}>
							<LayoutGridIcon />
							Views
							<DropdownMenuShortcut>{shortcut("⇧⌘O")}</DropdownMenuShortcut>
						</DropdownMenuCheckboxItem>
					) : null}
					<DropdownMenuItem data-window-menu="events" disabled={waiting} onClick={() => void s.openEvents()}>
						<AudioLinesIcon />
						Events
						<DropdownMenuShortcut>{shortcut("⇧⌘L")}</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem data-window-menu="files" disabled={waiting} onClick={() => s.openFiles()}>
						<FolderTreeIcon />
						Files
					</DropdownMenuItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuGroup>
					<DropdownMenuItem data-window-menu="settings" onClick={() => s.openSettings()}>
						<SettingsIcon />
						Settings
						<DropdownMenuShortcut>{shortcut("⌘,")}</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem data-window-menu="manual" disabled={waiting} onClick={() => s.openManual()}>
						<BookOpenIcon />
						Manual
					</DropdownMenuItem>
				</DropdownMenuGroup>
				{/* Off a Mac the window shows no menu bar (electron/main.ts): its menus open from here. */}
				{s.platform !== "darwin" && bridge.appMenu ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem
								data-slot="app-menu"
								onClick={() => {
									const at = trigger.current?.getBoundingClientRect();
									void bridge.appMenu?.(at?.left ?? 0, at?.bottom ?? 0);
								}}
							>
								<AppWindowIcon />
								App menu…
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A history entry's name as text, for the history list's search: matches what `NavEntryFace` shows. */
function navEntryLabel(entry: NavEntry): string {
	const s = store;
	switch (entry.kind) {
		case "events":
			return "Events";
		case "manual":
			return "Manual";
		case "files":
			return "Files";
		case "view":
			return s.view ? `Views · ${s.view}` : "Views";
		case "settings": {
			const parts = ["Settings"];
			if (entry.section && LABELS[entry.section]) parts.push(LABELS[entry.section]);
			if (entry.agent) parts.push(entry.agent);
			return parts.join(" · ");
		}
		case "task": {
			const tab = s.tabs.find((t) => t.kind === "task" && t.task === entry.task);
			return tab ? `${tab.agent} #${entry.task}` : `Task #${entry.task}`;
		}
		case "chat":
			return !s.hasTitle(entry.agent, entry.session) ? entry.agent : `${entry.agent} · ${s.titleOf(entry.agent, entry.session)}`;
	}
}

/** Row face for a navigation history entry, matching `TabFace` (20px avatar/icon slot + truncated label). */
function NavEntryFace({ entry }: { entry: NavEntry }) {
	const s = store;
	const openTab =
		entry.kind === "chat"
			? s.tabs.find((t) => t.kind === "chat" && t.agent === entry.agent && t.session === entry.session)
			: entry.kind === "task"
				? s.tabs.find((t) => t.kind === "task" && t.task === entry.task)
				: undefined;
	useModel(openTab ?? s);
	const speech = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	const audio = tabAudioState(openTab ?? (entry.kind === "chat" ? { kind: "chat", agent: entry.agent, session: entry.session } : undefined), speech);
	const isLiveChat = Boolean(entry.kind === "chat" && s.sessionLiveCount(entry.agent, entry.session) > 0);
	const chatStatus: TileStatus | undefined = entry.kind === "chat"
		? {
				...EMPTY_TILE_STATUS,
				waits: openTab && s.waits(openTab) ? 1 : 0,
				failed: s.standing(entry.agent, [entry.session]) === "failed" ? 1 : 0,
				unread: openTab?.unread ? 1 : 0,
				working: openTab && s.isWorking(openTab) ? 1 : 0,
				queued: !(openTab && s.isWorking(openTab)) && openTab?.isQueued ? 1 : 0,
				draft: openTab ? (openTab.hasDraft ? 1 : 0) : s.hasDraft(entry.agent, entry.session) ? 1 : 0,
				background: !(openTab && s.isWorking(openTab)) && s.hasWorkingBackground(entry.agent, entry.session) ? 1 : 0,
			}
		: undefined;
	return (
		<>
			<span data-slot="tab-icon" className="grid size-5 flex-none place-items-center">
				{entry.kind === "events" ? (
					<AudioLinesIcon />
				) : entry.kind === "settings" ? (
					<SettingsIcon />
				) : entry.kind === "manual" ? (
					<BookOpenIcon />
				) : entry.kind === "files" ? (
					<FolderTreeIcon />
				) : entry.kind === "view" ? (
					<LayoutGridIcon />
				) : entry.kind === "task" ? (
					<ListIcon />
				) : audio === "speaking" ? (
					<ReadAloudInlineBars loading={speech.speakingPhase === "loading"} stopOnHover={false} className="size-4 text-primary" />
				) : audio === "remote-speaking" ? (
					<InlineSoundBars loading={Boolean(speech.remoteOwner?.loading)} className="size-4 text-primary" />
				) : audio === "armed" ? (
					<Volume2Icon className="size-4 text-primary" />
				) : (
					<AgentAvatar
						agent={{
							id: entry.agent,
							color: s.agent(entry.agent)?.color,
							initials: s.agent(entry.agent)?.initials,
							main: s.agent(entry.agent)?.main,
						}}
						size="sm"
						className="data-[size=sm]:size-5"
					>
						{chatStatus ? <TileBadges status={chatStatus} size="xs" ringClass="ring-popover" /> : null}
					</AgentAvatar>
				)}
			</span>
			<span data-slot="tab-name" className="flex-1 truncate">
				{entry.kind === "chat" ? (
					!s.hasTitle(entry.agent, entry.session) ? (
						entry.agent
					) : (
						<>
							{entry.agent} · <Title agent={entry.agent} session={entry.session} />
						</>
					)
				) : (
					navEntryLabel(entry)
				)}
			</span>
			{isLiveChat ? <RadioIcon data-slot="tab-live" aria-label="Live shared conversation" className="size-3! shrink-0 text-info" /> : null}
		</>
	);
}

/**
 * Back/forward navigation controls for the top bar (sidebar header when open, leading bar when collapsed).
 * Left-click steps one entry; right-click opens a searchable popup of previous or next history entries (same combobox
 * chrome as `TabListButton`), letting the owner jump straight to any point in the stack.
 */
function HistoryNav({ noDrag, className }: { noDrag?: boolean; className?: string }) {
	const s = useModel(store);
	const [menu, setMenu] = useState<-1 | 1 | null>(null);
	const [query, setQuery] = useState("");
	const backRef = useRef<HTMLButtonElement>(null);
	const forwardRef = useRef<HTMLButtonElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const items = menu ? s.navList(menu) : [];
	const open = menu !== null && items.length > 0;

	const openMenu = (dir: -1 | 1) => (e: React.MouseEvent<HTMLButtonElement>) => {
		if (!s.navList(dir).length) return;
		e.preventDefault();
		setQuery("");
		setMenu(dir);
	};

	const close = () => {
		setMenu(null);
		setQuery("");
	};

	useEffect(() => {
		if (!open) return;
		const id = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(id);
	}, [open, menu]);

	return (
		<Combobox<NavHistoryItem>
			items={items}
			autoHighlight
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
			inputValue={query}
			onInputValueChange={setQuery}
			value={null}
			onValueChange={(item) => {
				if (!item) return;
				close();
				void store.goToNav(item.index);
			}}
			itemToStringLabel={(item) => navEntryLabel(item.entry)}
			filter={comboboxFilter}
			isItemEqualToValue={(a, b) => a.index === b.index}
		>
			<ButtonGroup data-slot="history-nav" aria-label="Navigation" className={cn("shrink-0", noDrag && "[-webkit-app-region:no-drag]", className)}>
				<HoverTooltip disabled={open}>
					<TooltipTrigger
						render={
							<Button
								ref={backRef}
								variant="ghost"
								size="icon-xs"
								data-action="nav-back"
								aria-label="Back"
								disabled={!s.canGoBack}
								onClick={() => void s.goBack()}
								onContextMenu={openMenu(-1)}
							/>
						}
					>
						<ChevronLeftIcon />
					</TooltipTrigger>
					<TooltipContent side="bottom">Back<Kbd>{navShortcut("back", s.platform)}</Kbd></TooltipContent>
				</HoverTooltip>
				<HoverTooltip disabled={open}>
					<TooltipTrigger
						render={
							<Button
								ref={forwardRef}
								variant="ghost"
								size="icon-xs"
								data-action="nav-forward"
								aria-label="Forward"
								disabled={!s.canGoForward}
								onClick={() => void s.goForward()}
								onContextMenu={openMenu(1)}
							/>
						}
					>
						<ChevronRightIcon />
					</TooltipTrigger>
					<TooltipContent side="bottom">Forward<Kbd>{navShortcut("forward", s.platform)}</Kbd></TooltipContent>
				</HoverTooltip>
			</ButtonGroup>
			<ComboboxContent
				data-history-menu={menu === 1 ? "forward" : "back"}
				align="start"
				anchor={menu === 1 ? forwardRef : backRef}
				className="w-72"
			>
				<ComboboxInput
					ref={inputRef}
					showTrigger={false}
					placeholder={menu === 1 ? "Search forward history" : "Search back history"}
					className="has-[[data-slot=input-group-control]:focus-visible]:border-input/30 has-[[data-slot=input-group-control]:focus-visible]:ring-0"
				/>
				<ComboboxEmpty>No matching history.</ComboboxEmpty>
				<ComboboxList>
					{(item: NavHistoryItem) => (
						<ComboboxItem key={item.index} value={item} data-index={item.index}>
							<NavEntryFace entry={item.entry} />
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

function NewConversationButton({ group, disabled, noDrag }: { group?: string; disabled?: boolean; noDrag?: boolean }) {
	const s = store;
	const front = group ? s.tabOf(dock.findGroup(s.dock, group)?.front) : s.active;
	const agent = s.soleAgent()?.id ?? (front && (front.kind === "chat" || front.kind === "task") && s.agent(front.agent) ? front.agent : undefined);
	const folderName = s.folderFilter ? s.projectName(s.folderFilter) : undefined;
	const say = folderName
		? (agent ? `New conversation in ${folderName}, with ${agent}` : `New conversation in ${folderName}`)
		: (agent ? `New conversation with ${agent}` : "New conversation");
	return <HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" disabled={disabled} className={cn("shrink-0 text-muted-foreground", noDrag && "[-webkit-app-region:no-drag]")} onClick={() => (group && s.focusGroup(group), void s.newConversation())} aria-label={say} />}><PlusIcon /></TooltipTrigger><TooltipContent side="bottom">{say}<Kbd>{shortcut("⌘T")}</Kbd></TooltipContent></HoverTooltip>;
}

/** A tab's name as text, for the tab list's search: what its face shows. */
function tabLabel(item: string): string {
	const s = store;
	const pane = paneOf(item);
	if (pane) return pane === "code" ? "Code panel" : "Views";
	const tab = s.tabOf(item);
	if (!tab) return item;
	if (tab.kind === "events") return "Events";
	if (tab.kind === "manual") return "Manual";
	if (tab.kind === "files") return "Files";
	if (tab.kind === "view") return s.view ? `Views · ${s.view}` : "Views";
	if (tab.kind === "settings") return "Settings";
	if (tab.kind === "task") return `${tab.agent} #${tab.task}`;
	if (tab.kind === "live-share") {
		const rs = s.remoteShareOf(tab.liveShareId ?? tab.session);
		return rs ? `${rs.hostName} · ${rs.title}` : tab.agent;
	}
	if (tab.kind === "peer-chat") return `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}`;
	return !s.hasTitle(tab.agent, tab.session) ? tab.agent : `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}`;
}

/**
 * The list of a row's tabs, after its last tab, before the new conversation's button: stock's combobox in a popup, a
 * search over the tabs' names above every tab, the one in front checked, so that a tab the row has scrolled out of
 * sight is a few letters away. Beside the new conversation's button while the row has two tabs or more: after the
 * tabs, it moves none of them when it comes or goes. No shortcut of its own: ⇧⌘A, the browsers' key for it, attaches
 * files here, and the palette (⌘K) finds any tab by name.
 */
function TabListButton({ items, front, noDrag }: { items: string[]; front?: string; noDrag?: boolean }) {
	const say = "Search the tabs";
	return (
		<Combobox<string> items={items} autoHighlight value={front ?? null} onValueChange={(item) => void (item && store.front(item))} itemToStringLabel={tabLabel} filter={comboboxFilter}>
			<HoverTooltip>
				<TooltipTrigger render={<ComboboxPrimitive.Trigger render={<Button variant="ghost" size="icon-xs" data-slot="tab-list" className={cn("shrink-0 text-muted-foreground", noDrag && "[-webkit-app-region:no-drag]")} aria-label={say} />} />}><ChevronDownIcon /></TooltipTrigger>
				<TooltipContent side="bottom">{say}</TooltipContent>
			</HoverTooltip>
			<ComboboxContent align="end" className="w-72">
				{/* Stock means no ring in a combobox's popup, where the search always has the keyboard, but its focus-visible ring wins. */}
				<ComboboxInput showTrigger={false} placeholder="Search tabs" className="has-[[data-slot=input-group-control]:focus-visible]:border-input/30 has-[[data-slot=input-group-control]:focus-visible]:ring-0" />
				<ComboboxEmpty>No tab by that name.</ComboboxEmpty>
				<ComboboxList>{(item: string) => <ComboboxItem key={item} value={item} data-item={item}><TabFace item={item} /></ComboboxItem>}</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

/**
 * A row of tabs: a group's in a wide window, every tab of the window in a narrow one. Where nothing is to click, a
 * tab let go there goes to its end, and on the window's top row the bar around the tabs moves the window. Only the
 * outer non-scrolling row box carries `no-drag`, and ScrollArea resets `-webkit-app-region` to `initial` (`none`)
 * because the property is inherited — otherwise scrolled-off tabs inside ScrollArea inherit `no-drag` and leak
 * unclipped non-draggable regions leftward over the sidebar and rightward over `drag-space` in Electron 44+, while
 * keeping clicks, tab drag-and-drop and horizontal wheel scrolling working inside the row and the strip above/below
 * it draggable.
 */
function TabRow({ items, group, front, noDrag }: { items: string[]; group?: string; front?: string; noDrag?: boolean }) {
	const s = useModel(store);
	const [end, setEnd] = useState(false);
	const dragging = s.dragging !== undefined || s.tabDragIn;
	const strip = useRef<HTMLDivElement>(null);
	const order = items.join(" ");
	useLayoutEffect(() => {
		const view = strip.current?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
		const list = view?.querySelector<HTMLElement>("[role=tablist]");
		if (!view || !list) return;
		// A shortcut can change the selection without moving focus. Only a new keyboard focus should override it.
		let keyboard: Element | undefined;
		let lastScroll = view.scrollLeft;
		let scrolledAway = false;
		const measure = () => {
			const bounds = view.getBoundingClientRect();
			// Leave room for the edge fade, down to the list's own padding in the tightest strips.
			const inset = Math.max(3, Math.min(8, (bounds.width - 96) / 2));
			view.style.setProperty("--scroll-fade-size", `${inset}px`);
			view.style.setProperty("--tab-limit", `${Math.max(96, bounds.width - 2 * inset)}px`);
			return { bounds, inset };
		};
		const reveal = () => {
			const { bounds, inset } = measure();
			const target = keyboard?.matches(":focus-visible") ? keyboard : list.querySelector('[role=tab][aria-selected="true"]');
			if (!target) return;
			const r = target.getBoundingClientRect();
			if (r.right > bounds.right - inset) view.scrollLeft += Math.ceil(r.right - bounds.right + inset);
			else if (r.left < bounds.left + inset) view.scrollLeft -= Math.ceil(bounds.left + inset - r.left);
			lastScroll = view.scrollLeft;
		};
		const syncScroll = () => {
			if (scrolledAway) return;
			const max = Math.max(0, view.scrollWidth - view.clientWidth);
			// Widening the viewport clamps scrollLeft at the trailing edge; don't mistake that for a user scroll.
			if (lastScroll > max && Math.abs(view.scrollLeft - max) <= 1) {
				lastScroll = view.scrollLeft;
				return;
			}
			if (Math.abs(view.scrollLeft - lastScroll) > 0.25) scrolledAway = true;
		};
		reveal();
		view.addEventListener("scroll", syncScroll, { passive: true });
		const observer = new ResizeObserver((entries) => {
			const viewResized = entries.some((entry) => entry.target === view);
			if (viewResized) keyboard = undefined;
			syncScroll();
			if (scrolledAway) {
				if (viewResized) measure();
				return;
			}
			reveal();
		});
		observer.observe(view);
		observer.observe(list);
		// A pointer down on a nested Close must not move the target out from under the pointer.
		const onFocus = (e: FocusEvent) => {
			if (!(e.target instanceof Element && e.target.matches("[role=tab]:focus-visible"))) return;
			keyboard = e.target;
			scrolledAway = false;
			reveal();
		};
		list.addEventListener("focusin", onFocus);
		return () => {
			observer.disconnect();
			view.removeEventListener("scroll", syncScroll);
			list.removeEventListener("focusin", onFocus);
		};
	}, [front, order]);
	// The row and its end are one box, so that the end, which takes no room, takes no gap of the bar either.
	return (
		<div data-slot="tab-row" className={cn("flex min-w-0 items-center", noDrag && "[-webkit-app-region:no-drag]")}>
			<ScrollArea ref={strip} className={cn("flex min-h-0 min-w-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x", noDrag && "[-webkit-app-region:initial]")}>
				<ScrollContent className={cn(items.length > 1 && "min-w-fit")}>
					<Tabs value={front ?? null} onValueChange={(item) => typeof item === "string" && store.front(item)}>
						<TabsList aria-label="Tabs" className="max-w-full gap-1">
							{items.map((item, i) => <DockTab key={item} item={item} row={items} index={i} grouped={Boolean(group)} end={end && i === items.length - 1} />)}
						</TabsList>
					</Tabs>
				</ScrollContent>
			</ScrollArea>
			{/* Draw the insertion mark outside the scrolling clip, even if the final tab is offscreen. */}
			{group ? <span data-slot="row-end" className="relative h-8 w-0 flex-none">{dragging ? <span
				className={cn("absolute inset-y-0 left-0 z-10 w-10", end && "before:absolute before:inset-y-2 before:-left-1 before:w-1 before:rounded-full before:bg-primary")}
				onDragOver={(e) => {
					if (!tabDragKind(e)) return;
					e.preventDefault();
					e.dataTransfer.dropEffect = "move";
					setEnd(true);
				}}
				onDragLeave={() => setEnd(false)}
				onDrop={(e) => (setEnd(false), landed(e, { group }))}
			/> : null}</span> : null}
		</div>
	);
}

/**
 * A group's bar: its tabs, and its button for a new conversation. A group along the top of the window is the
 * window's title bar there too: it moves the window, the one at the left carries the side bar's button (or makes room
 * for a Mac's window buttons), the one at the right the window's controls.
 */
function GroupBar({ g, sides, column, leadPadding, resizing, drawer, ref }: { g: dock.Group; sides: dock.Sides; column: boolean; leadPadding?: string; resizing?: boolean; drawer: boolean; ref?: React.Ref<HTMLElement> }) {
	const s = useModel(store);
	const items = g.items.filter((i) => !paneOf(i) || (paneOf(i) === "view" ? s.hasView : true));
	const topLeft = sides.top && sides.left;
	const lead = topLeft && !column;
	const tail = sides.top && sides.right;
	const calling = useOffscreenCalling(s.activity(), (id) => s.agentActiveSessions(id));
	const leadPresence = useAnimatedPresence(lead, 220, "grid-template-columns");
	const hasLeadItems = leadPresence.mounted && (calling.length > 0 || s.connecting || s.service.status !== "ready" || !s.connected);
	// The tab list's button and the new conversation's go together, side by side without the bar's gap, on a row that
	// holds a conversation: a row of the panes alone (two tabs at most) has neither, an empty row only the new conversation's.
	const talks = items.some((i) => paneOf(i) !== "code");
	// The bar has no padding: the last control ends on the edge of the pane's frame below, and the first tab starts the
	// tab list's own 3px inside the other, room for its focus ring. In wide mode the sidebar toggle and history arrows stay
	// pinned at top-left while `marginLeft` and the lead activity cluster animate in lockstep with the sidebar shell, keeping
	// the bar's `-webkit-app-region: drag` completely off the pinned controls so Electron never steals their clicks.
	return (
		<header
			ref={ref}
			data-slot="group-bar"
			data-group={g.id}
			data-lead-animated={topLeft && leadPadding !== undefined ? "" : undefined}
			data-resizing={resizing || undefined}
			style={topLeft && leadPadding !== undefined ? { marginLeft: leadPadding } : undefined}
			className={cn("@container/title flex flex-none items-center gap-1 text-sm", sides.top ? "h-12 pt-2.5 pb-1.5 [-webkit-app-region:drag]" : "h-9", lead && leadPadding === undefined && "pl-[calc(var(--spacing-window-buttons)-6px)]", tail && s.platform !== "darwin" && !drawer && "pr-window-controls")}
		>
			{lead && leadPadding === undefined ? <SidebarCycleButton className="[-webkit-app-region:no-drag]" tooltipSide="bottom" tooltipAlign="start" /> : null}
			{lead && leadPadding === undefined ? <HistoryNav noDrag /> : null}
			{topLeft && leadPadding !== undefined ? (
				hasLeadItems ? (
					<div
						data-slot="lead-cluster"
						data-state={leadPresence.shown ? "open" : "closed"}
						data-resizing={resizing || undefined}
						inert={!lead ? true : undefined}
						className="-mr-1 shrink-0"
						onTransitionEnd={leadPresence.onTransitionEnd}
					>
						<div className="flex items-center gap-1 pr-1">
							<ConnectionStatusButton />
							<ActivityRow calling={calling} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={96} align="start" className={items.length ? "@max-sm/title:hidden" : undefined} noDrag />
							{s.connecting ? <ConnectingPill /> : null}
						</div>
					</div>
				) : null
			) : (
				<>
					{lead ? <ConnectionStatusButton /> : null}
					{lead ? <ActivityRow calling={calling} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={96} align="start" className={items.length ? "@max-sm/title:hidden" : undefined} noDrag /> : null}
					{lead && s.connecting ? <ConnectingPill /> : null}
				</>
			)}
			<TabRow items={items} group={g.id} front={g.front} noDrag={sides.top} />
			{talks || !items.length ? (
				<div className="flex shrink-0 items-center">
					{talks && items.length > 1 ? <TabListButton items={items} front={g.front} noDrag={sides.top} /> : null}
					<NewConversationButton group={g.id} disabled={s.loadingWorkspace} noDrag={sides.top} />
				</div>
			) : null}
			{/* Fill remaining top-row bar space as a drag handle without reserving a fixed gap when tabs overflow. */}
			{tail ? (
				<>
					<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
					<AttentionTrigger noDrag />
					<CodePanelTrigger noDrag />
					<WindowControls />
				</>
			) : sides.top ? (
				<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
			) : null}
		</header>
	);
}

/** A narrow window's one row: the side bar's button, every tab of the window, and the window's controls. */
export function TitleBar({ ref, pinnedChrome, columnShown, leadPadding, resizing }: { ref?: React.Ref<HTMLElement>; pinnedChrome?: boolean; columnShown?: boolean; leadPadding?: string; resizing?: boolean }) {
	const s = useModel(store);
	// Drawn again when the window crosses the width where the panes become sheets: what the icons say depends on it.
	useMediaQuery(ROOM);
	const { isMobile, openMobile } = useSidebar();
	const column = columnShown !== undefined ? columnShown : (s.sidebar && !isMobile);
	const liveCalling = useOffscreenCalling(s.activity(), (id) => s.agentActiveSessions(id));
	// While the mobile Sheet is open, freeze TitleBar's off-screen activity icons so registering the
	// Sheet's sidebar rows doesn't make ActivityRow vanish and jump the tab strip behind the Sheet.
	const frozenCalling = useRef(liveCalling);
	const freezeCalling = isMobile && openMobile;
	if (!freezeCalling) frozenCalling.current = liveCalling;
	const calling = freezeCalling ? frozenCalling.current : liveCalling;
	const leadPresence = useAnimatedPresence(!column, 220, "grid-template-columns");
	const hasLeadItems = leadPresence.mounted && (calling.length > 0 || s.connecting || s.service.status !== "ready" || !s.connected);
	// This row runs to the window's edge, the pane's frame below stops `pr-1.5` short of it: the last control ends on that
	// frame's edge, and the first tab starts the tab list's own 3px inside its other, as in a group's bar.
	return (
		<header
			ref={ref}
			data-slot="title-bar"
			data-lead-animated={pinnedChrome ? "" : undefined}
			data-resizing={resizing || undefined}
			style={pinnedChrome && leadPadding !== undefined ? { marginLeft: leadPadding } : undefined}
			className={cn("@container/title flex h-12 flex-none items-center gap-1 pt-2.5 pb-1.5 text-sm [-webkit-app-region:drag]", s.platform === "darwin" ? "pr-1.5" : "pr-window-controls", !pinnedChrome && !column && "pl-window-buttons")}
		>
			{pinnedChrome || column ? null : <SidebarCycleButton className="[-webkit-app-region:no-drag]" tooltipSide="bottom" tooltipAlign="start" />}
			{pinnedChrome || column ? null : <HistoryNav noDrag />}
			{pinnedChrome ? (
				hasLeadItems ? (
					<div
						data-slot="lead-cluster"
						data-state={leadPresence.shown ? "open" : "closed"}
						data-resizing={resizing || undefined}
						inert={column ? true : undefined}
						className="-mr-1 shrink-0"
						onTransitionEnd={leadPresence.onTransitionEnd}
					>
						<div className="flex items-center gap-1 pr-1">
							<ConnectionStatusButton />
							<ActivityRow calling={calling} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={76} align="start" className={s.tabs.length ? "@max-sm/title:hidden" : undefined} noDrag />
							{s.connecting ? <ConnectingPill /> : null}
						</div>
					</div>
				) : null
			) : (
				<>
					{column ? null : <ConnectionStatusButton />}
					{/* When native window buttons take most of the bar, activity is still in the sidebar. */}
					{column ? null : <ActivityRow calling={calling} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={76} align="start" className={s.tabs.length ? "@max-sm/title:hidden" : undefined} noDrag />}
					{!column && s.connecting ? <ConnectingPill /> : null}
				</>
			)}
			<TabRow items={s.ordered.map((t) => t.item)} front={s.active?.item} noDrag />
			<div className="flex shrink-0 items-center">
				{s.ordered.length > 1 ? <TabListButton items={s.ordered.map((t) => t.item)} front={s.active?.item} noDrag /> : null}
				<NewConversationButton disabled={s.loadingWorkspace} noDrag />
			</div>
			<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
			<AttentionTrigger noDrag />
			<CodePanelTrigger noDrag />
			<WindowControls />
		</header>
	);
}

/**
 * What a tab draws, and what happens when drawing it throws. Every payload the daemon sends is taken as it comes
 * (api.ts declares shapes, it does not check them): one tone, field or answer that this page did not expect used to
 * blank the whole window — the side bar, the tabs and every other conversation with it. Here only the tab that
 * failed says so, the rest of the window goes on, and closing the tab is the way out of it.
 */
class TabBoundary extends Component<{ what: string; close: () => void; children: ReactNode }, { error?: Error }> {
	state: { error?: Error } = {};
	static getDerivedStateFromError(error: Error) {
		return { error };
	}
	componentDidCatch(error: Error) {
		console.error(`pine: ${this.props.what} could not be drawn`, error);
	}
	render() {
		const error = this.state.error;
		if (!error) return this.props.children;
		return (
			<PaneFrame>
				<Empty className="min-h-0 justify-center-safe overflow-y-auto">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<TriangleAlertIcon />
						</EmptyMedia>
						<EmptyTitle>Could not show that tab</EmptyTitle>
						<EmptyDescription className="select-text">{error.message || String(error)}</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button variant="outline" size="sm" onClick={this.props.close}>
							Close it
						</Button>
					</EmptyContent>
				</Empty>
			</PaneFrame>
		);
	}
}

/** Keeps recently active open conversations' CodePanels mounted (hidden) in dock mode so switching tabs never remounts Browser, Design, Canvas, Terminal, or Editor. */
const MAX_WARM_CODE_PANELS = 8;

function CodePanelHost() {
	const s = useModel(store);
	const sheet = !useMediaQuery(ROOM);
	const envKey = `${s.service.host ?? ""}\0${s.home ?? ""}`;
	const warmRef = useRef<{ env: string; ids: number[] }>({ env: envKey, ids: [] });
	if (warmRef.current.env !== envKey) {
		warmRef.current = { env: envKey, ids: [] };
	}
	const openById = new Map(s.tabs.map((t) => [t.id, t]));
	const current = s.codeTab;
	if (current) openById.set(current.id, current);
	const nextIds = warmRef.current.ids.filter((id) => openById.has(id));
	if (current) {
		const idx = nextIds.indexOf(current.id);
		if (idx >= 0) nextIds.splice(idx, 1);
		nextIds.push(current.id);
		if (nextIds.length > MAX_WARM_CODE_PANELS) nextIds.splice(0, nextIds.length - MAX_WARM_CODE_PANELS);
	}
	warmRef.current.ids = nextIds;

	if (!current) {
		return (
			<PaneFrame>
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon"><CodeXmlIcon /></EmptyMedia>
						<EmptyTitle>No conversation is open</EmptyTitle>
						<EmptyDescription>The code panel shows the files, changes, terminal, browser and design canvas for the most recent conversation. Open a conversation to use it.</EmptyDescription>
					</EmptyHeader>
				</Empty>
			</PaneFrame>
		);
	}

	if (sheet) {
		return (
			<TabBoundary key={`code:${current.id}`} what="code panel" close={() => (s.close("code"), s.touch())}>
				<CodePanel tab={current} active />
			</TabBoundary>
		);
	}

	const mountedTabs = nextIds
		.map((id) => openById.get(id))
		.filter((t): t is NonNullable<typeof t> => Boolean(t))
		.sort((a, b) => a.id - b.id);

	return (
		<>
			{mountedTabs.map((tab) => {
				const isActive = tab.id === current.id;
				return (
					<div
						key={`code:${tab.id}`}
						aria-hidden={!isActive || undefined}
						inert={!isActive ? true : undefined}
						className={isActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}
					>
						<TabBoundary what="code panel" close={() => (s.close("code"), s.touch())}>
							<CodePanel tab={tab} active={isActive} />
						</TabBoundary>
					</div>
				);
			})}
		</>
	);
}

/** What a tab or a pane shows, in its group's body or alone in a narrow window. */
function Body({ item }: { item: string }) {
	const s = useModel(store);
	const pane = paneOf(item);
	if (pane === "code") return <CodePanelHost />;
	if (pane === "view") return <ViewAside />;
	const tab = s.tabOf(item);
	if (!tab) return <NoTab />;
	return (
		<TabBoundary key={tab.id} what={tab.kind === "chat" ? `conversation` : tab.kind} close={() => s.closeTab(tab)}>
			{tab.kind === "settings" ? <Settings /> : tab.kind === "manual" ? <Manual /> : tab.kind === "files" ? <HomeFiles /> : tab.kind === "events" ? <Events tab={tab} /> : tab.kind === "view" ? <ViewAside /> : tab.kind === "live-share" ? <LiveShareTab tab={tab} /> : <Conversation key={tab.id} tab={tab} />}
		</TabBoundary>
	);
}

/** The frame of a pane in a group: the card every tab's content is drawn on. */
function PaneFrame({ children }: { children: React.ReactNode }) {
	return <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background text-sm">{children}</div>;
}

/** How near an edge of the window a dragged tab has to be for that edge, not the edge of the group under it. */
const WINDOW_BAND = 48;

/**
 * Where a dragged tab would go when let go over a group: the group itself, a new group at one of its edges, or, in
 * the band along an edge of the window, a new group along that whole edge. Lies over the group's body only while a
 * tab is dragged, so that what is drawn there (a view's frame, the app's own browser page) cannot take the drag for
 * itself. `rect` and `area` (the whole window's room) are in the same coordinates.
 */
function DropZones({ group, rect, sides, area }: { group: string; rect: dock.Rect; sides: dock.Sides; area: dock.Rect }) {
	const [zone, setZone] = useState<{ zone: dock.Zone; window: boolean }>();
	const at = (e: React.DragEvent) => {
		const r = e.currentTarget.getBoundingClientRect();
		const x = rect.x + e.clientX - r.left;
		const y = rect.y + e.clientY - r.top;
		const edge = dock.windowEdgeOf(sides, rect, area, x, y, WINDOW_BAND);
		return edge ? { zone: edge, window: true } : { zone: dock.zoneOf(rect, x, y), window: false };
	};
	const whole = zone ? (zone.window ? dock.windowRect(area, zone.zone as dock.Edge) : dock.zoneRect(rect, zone.zone)) : undefined;
	// Drawn from this body's corner: a mark along the window's edge reaches over the groups beside it.
	const mark = whole ? { x: whole.x - rect.x, y: whole.y - rect.y, width: whole.width, height: whole.height } : undefined;
	const tag = zone ? `${zone.window ? "window-" : ""}${zone.zone}` : undefined;
	return (
		<div
			data-slot="drop-zones"
			data-group={group}
			data-zone={tag}
			className="absolute z-20"
			style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
			onDragOver={(e) => {
				if (!tabDragKind(e)) return;
				e.preventDefault();
				e.dataTransfer.dropEffect = "move";
				const z = at(e);
				if (z.zone !== zone?.zone || z.window !== zone?.window) setZone(z);
			}}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setZone(undefined)}
			onDrop={(e) => {
				const z = at(e);
				setZone(undefined);
				landed(e, z.zone === "center" ? { group } : { group, edge: z.zone, window: z.window });
			}}
		>
			{mark ? <div className="pointer-events-none absolute rounded-xl bg-primary/15 ring-2 ring-primary/60 ring-inset transition-all duration-100" style={{ left: mark.x, top: mark.y, width: mark.width, height: mark.height }} /> : null}
		</div>
	);
}

/** The one empty group a window with no tab shows. */
const NONE: dock.Group = { kind: "group", id: "g-none", items: [] };

/** The room between two groups: the edge that is dragged. */
const GAP = 6;
/** The page's root font size in pixels, which rem are of. */
const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
/**
 * Preferred group width: room for the composer toolbar at full icon size (420px - 32px padding - 2px border = 386px >= @sm).
 * Groups shrink together down to the compact width. Below that, DockArea shows one strip without changing the saved layout.
 */
export const PANE_MIN = 420;
/** How tall a group's bar is (h-12 along the top of the window, h-9 elsewhere), in pixels at the page's root font size. */
const barHeight = (top: boolean) => (top ? 3 : 2.25) * rem();

/**
 * The edge between two groups: dragged, it moves the room from one to the other; double-clicked, it shares it
 * equally; focused (with the stock handle's focus ring), the arrow keys move it. `next` names the panes of the group after it (the side panel, the view),
 * for whoever looks for the edge before one.
 */
function Edge({ h, next }: { h: dock.Handle; next?: string }) {
	const row = h.dir === "row";
	// From the shares as drawn, which keep each group at its least whatever the tree says: the edge moves from where it is seen.
	const by = (px: number) => store.resizeSplit(h.split, dock.dragEdge(h.sizes, h.index, px, h.length, h.least), true);
	const drag = useRef<{ pointer: number; start: number; edge: dock.Handle; sizes: number[] }>(undefined);
	const resize = (e: React.PointerEvent<HTMLDivElement>) => {
		const held = drag.current;
		if (!held || held.pointer !== e.pointerId) return;
		// Cancellation and lost capture can report (0, 0). Keep the last real position.
		const { edge } = held;
		if (e.type === "pointermove" || e.type === "pointerup") {
			const pos = edge.dir === "row" ? e.clientX : e.clientY;
			held.sizes = dock.dragEdge(edge.sizes, edge.index, pos - held.start, edge.length, edge.least);
		}
		const done = e.type !== "pointermove";
		if (done) drag.current = undefined;
		store.resizeSplit(edge.split, held.sizes, done);
	};
	return (
		<div
			data-slot="dock-edge"
			data-split={h.split}
			data-next={next}
			role="separator"
			tabIndex={0}
			aria-orientation={row ? "vertical" : "horizontal"}
			aria-valuenow={Math.round(100 * h.sizes.slice(0, h.index + 1).reduce((sum, size) => sum + size, 0))}
			onKeyDown={(e) => {
				const step = e.shiftKey ? 100 : 20;
				const keys: Record<string, number> = row ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step };
				if (!(e.key in keys)) return;
				e.preventDefault();
				by(keys[e.key]);
			}}
			title="Drag to resize the groups"
			className={cn("absolute z-10 touch-none rounded-full after:absolute after:rounded-full after:bg-ring/0 after:transition-colors hover:after:bg-ring/50 active:after:bg-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden", row ? "cursor-col-resize after:inset-y-2 after:left-1/2 after:w-0.5 after:-translate-x-1/2" : "cursor-row-resize after:inset-x-2 after:top-1/2 after:h-0.5 after:-translate-y-1/2")}
			style={{ left: h.rect.x, top: h.rect.y, width: h.rect.width, height: h.rect.height }}
			onPointerDown={(e) => {
				if (e.button !== 0 || drag.current) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				drag.current = { pointer: e.pointerId, start: row ? e.clientX : e.clientY, edge: h, sizes: h.sizes };
			}}
			onPointerMove={resize}
			onPointerUp={resize}
			onPointerCancel={resize}
			onLostPointerCapture={resize}
			onDoubleClick={() => {
				const split = dock.findNode(store.dock, h.split);
				if (split?.kind === "split") store.resizeSplit(h.split, split.sizes.map(() => 1), true);
			}}
		/>
	);
}

/**
 * The window's tabs arranged in groups (dock.ts) in a wide window, or one row of all tabs over the active one with
 * panes as sheets in a narrow one (`s.sheets`). Everything is drawn in one flat layer per kind (bars, bodies,
 * edges/sheets), with the bodies layer always keyed by item (`t<id>`, `pane:*`, `g-none`) and never by mode or
 * position: moving a tab to another group, splitting a group, or crossing the 1024px breakpoint keeps the active
 * conversation mounted in place — no remount, no scroll flash, and no lost local state.
 */
function DockArea({
	column,
	railOnly,
	narrow = false,
	columnShown = column,
	railShown = false,
	resizing = false,
}: {
	column: boolean;
	railOnly: boolean;
	narrow?: boolean;
	columnShown?: boolean;
	railShown?: boolean;
	resizing?: boolean;
}) {
	const s = useModel(store);
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	// In wide mode the favorites rail lives in the unified left sidebar shell; in narrow mode keep the
	// standalone rail seated behind the mobile Sheet too so enabling it takes effect immediately without
	// waiting for the Sheet to close (and dismissing the Sheet never jumps or reflows the chat).
	const showRail = Boolean(narrow && railOnly);
	// When the mobile Sheet covers the left 52px edge (or just started closing together with the rail on
	// `2 -> 0`), settle or unmount the standalone rail immediately so it never ghost-animates behind the Sheet.
	const prevOpenMobile = useRef(openMobile);
	const railCovered = isMobile && (openMobile || prevOpenMobile.current);
	useEffect(() => {
		prevOpenMobile.current = openMobile;
	}, [openMobile]);
	const mobileRail = useAnimatedPresence(showRail, 220, "transform", railCovered);
	const mountMobileRail = mobileRail.mounted && !(railCovered && !showRail);
	// Drawn again when the window crosses the width where the groups give way to one tab at a time and the panes to sheets (`store.sheets`).
	useMediaQuery(ROOM);
	const [room, setRoom] = useState<{ width: number; height: number }>();
	const [contentRoom, setContentRoom] = useState<{ width: number; height: number }>();
	// A ref of a callback that stays the same, so that the room is observed once, from when it is there.
	// Seeding from `getBoundingClientRect` keeps `room` ready even if the window starts narrow and widens before ResizeObserver fires.
	const measure = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		const update = (width: number, height: number) => setRoom((was) => (was && was.width === width && was.height === height ? was : { width, height }));
		const rect = el.getBoundingClientRect();
		if (rect.width || rect.height) update(rect.width, rect.height);
		const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width, entry.contentRect.height));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	// Live width of the dock content beside the animated Attention drawer so dock groups resize in lockstep with the drawer edge.
	const measureContent = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		const update = (width: number, height: number) => setContentRoom((was) => (was && was.width === width && was.height === height ? was : { width, height }));
		const rect = el.getBoundingClientRect();
		if (rect.width || rect.height) update(rect.width, rect.height);
		const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width, entry.contentRect.height));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	// The right inset changes with native caption buttons and fullscreen. Read it from the bar
	// in either layout so switching to one strip doesn't lose the measurement that put us there.
	const [caption, setCaption] = useState(0);
	const measureBar = useCallback((bar: HTMLElement | null) => {
		if (!bar) return;
		const update = () => setCaption(parseFloat(getComputedStyle(bar).paddingRight));
		update();
		const observer = new ResizeObserver(update);
		observer.observe(bar);
		return () => observer.disconnect();
	}, []);
	// Measure before Attention takes its share. Measuring the smaller dock instead would make the
	// drawer alternate between sheet and column. Never rewrite the saved tree for a smaller window.
	const tree = s.tabs.length ? s.dock : NONE;
	const groups = dock.groupsOf(tree);
	const leftInset = narrow ? (showRail ? FAVORITES_RAIL_WIDTH : GAP) : 0;
	const gutter = leftInset + GAP;
	// Leave a compact composer and readable transcript under each bar, even in a stack.
	const unit = rem();
	const compact = { row: 22 * unit, column: 18 * unit + barHeight(true) };
	const needed = dock.leastOf(tree, "row", compact, GAP) + gutter;
	const drawerWidth = Math.min(28 * unit, window.innerWidth * 0.44);
	const single = s.sheets || Boolean(room && tree.kind === "split" && (room.width < needed || room.height - GAP < dock.leastOf(tree, "column", compact, GAP)));
	const overlay = single || !room || room.width - drawerWidth < needed;
	const drawer = s.attentionOpen && !overlay ? drawerWidth : 0;
	const settledArea = !single && room ? { x: leftInset, y: 0, width: Math.max(0, room.width - gutter - drawer), height: room.height - GAP } : undefined;
	const settledAt = settledArea ? dock.layout(tree, settledArea, GAP, { row: (PANE_MIN / 16) * unit, column: compact.column }) : undefined;
	const liveWidth = contentRoom ? contentRoom.width : room ? room.width - drawer : 0;
	const area = !single && room ? { x: leftInset, y: 0, width: Math.max(0, liveWidth - gutter), height: room.height - GAP } : undefined;
	const at = area ? dock.layout(tree, area, GAP, { row: (PANE_MIN / 16) * unit, column: compact.column }) : undefined;
	// The last bar also needs the window commands, drag space and (for chats) the picker and Plus.
	// Evaluate against the settled width so animating Attention never flickers between dock and sheets.
	const sheets = single || Boolean(settledAt && !drawer && tree.kind === "split" && groups.some((g) => {
		const sides = settledAt.sides.get(g.id)!;
		if (!sides.top || !sides.right) return false;
		const talks = g.items.some((item) => !paneOf(item));
		return settledAt.groups.get(g.id)!.width - caption < (talks ? 18 : 15) * unit;
	}));
	const dragging = !sheets && (s.dragging !== undefined || s.tabDragIn);
	const leadPadding = !narrow
		? (columnShown ? "0px" : railShown ? "calc(var(--spacing-window-buttons) + 5.25rem - 52px)" : "calc(var(--spacing-window-buttons) + 5.25rem - 6px)")
		: undefined;
	/** Where a group's body lies: under its bar. */
	const bodyOf = (id: string): dock.Rect | undefined => {
		const r = at?.groups.get(id);
		if (!r) return undefined;
		const bar = barHeight(at!.sides.get(id)?.top === true);
		return { x: r.x, y: r.y + bar, width: r.width, height: Math.max(0, r.height - bar) };
	};
	// Each group's tab in front, drawn in its body; sorted by what it is, so that the order of the layer never changes.
	const shown = groups.map((g) => ({ g, item: g.front && (paneOf(g.front) !== "view" || s.hasView) ? g.front : undefined })).sort((a, b) => (a.item ?? a.g.id).localeCompare(b.item ?? b.g.id));
	const byId = [...groups].sort((a, b) => a.id.localeCompare(b.id));
	const tab = s.active;
	// Always one array at the same child position so React reconciles the active body's wrapper div and `<Body>` by key across `sheets` toggles.
	const bodies: Array<{ key: string; item?: string; g?: dock.Group; rect?: dock.Rect }> = sheets
		? [{ key: tab?.item ?? NONE.id, item: tab?.item }]
		: at
			? shown.map(({ g, item }) => ({ key: item ?? g.id, item, g, rect: bodyOf(g.id)! }))
			: [];
	const panes = sheets ? (Object.keys(PANE) as Beside[]).filter((which) => s.shown(which)) : [];
	const pane = panes.find((which) => dock.groupHolding(tree, PANE[which])?.id === s.focus) ?? panes[0];
	const loneGroup = !sheets && groups.length === 1;
	const content = (
		<div
			ref={measureContent}
			data-slot={sheets ? undefined : "dock"}
			data-dropping={dragging || undefined}
			className={sheets ? "relative flex min-h-0 min-w-0 flex-1 flex-col" : "relative min-h-0 min-w-0 flex-1 overflow-hidden"}
		>
			{sheets ? (
				<TitleBar ref={measureBar} pinnedChrome={!narrow} columnShown={columnShown} leadPadding={leadPadding} resizing={resizing} />
			) : at ? (
				byId.map((g) => {
					const r = at.groups.get(g.id)!;
					const sides = at.sides.get(g.id)!;
					// For a single group, anchor left & right in CSS so the bar tracks sidebar and Attention animations on the exact same frame.
					const barStyle = loneGroup ? { left: leftInset, right: GAP, top: 0 } : { left: r.x, top: r.y, width: r.width };
					return (
						<div key={g.id} className="absolute flex flex-col" style={barStyle}>
							<GroupBar g={g} sides={sides} column={columnShown} leadPadding={leadPadding} resizing={resizing} drawer={drawer > 0} ref={sides.top && sides.right && !drawer ? measureBar : undefined} />
						</div>
					);
				})
			) : null}
			{narrow ? (
				<div
					data-slot="favorites-rail-shell"
					data-rail-composited=""
					data-state={mobileRail.shown ? "open" : "closed"}
					inert={!showRail || (isMobile && openMobile) ? true : undefined}
					className="absolute top-12 bottom-0 left-0 z-10 flex w-[52px] overflow-x-clip"
					onTransitionEnd={mobileRail.onTransitionEnd}
				>
					{mountMobileRail ? (
						<div
							data-slot="favorites-rail-inner"
							data-state={mobileRail.shown ? "open" : "closed"}
							className="flex min-h-0 w-[52px] flex-none"
						>
							<StatusSurfaceActive value={showRail && !(isMobile && openMobile)}>
								<FavoritesRail standalone onActivate={() => isMobile && setOpenMobile(true)} />
							</StatusSurfaceActive>
						</div>
					) : null}
				</div>
			) : null}
			{bodies.map((b) => (
				<div
					key={b.key}
					id={!sheets ? (b.item === PANE.code ? "code-panel" : b.item === PANE.view ? "view-panel" : undefined) : undefined}
					data-slot={sheets ? "room" : "group-body"}
					data-group={b.g?.id}
					data-index={b.g ? groups.indexOf(b.g) : undefined}
					data-edges={b.g && at ? (["top", "left", "right", "bottom"] as const).filter((e) => at.sides.get(b.g!.id)?.[e]).join(" ") : undefined}
					data-focus={(b.g && s.focus === b.g.id) || undefined}
					// Clipped in dock mode: in a window too small for every group's least, a group's content is cut at its edge and never drawn over its neighbour.
					className={sheets ? "flex min-h-0 flex-1 pr-1.5 pb-1.5" : "absolute flex overflow-hidden"}
					style={
						loneGroup
							? { left: leftInset, right: GAP, top: barHeight(true), bottom: GAP }
							: b.rect
								? { left: b.rect.x, top: b.rect.y, width: b.rect.width, height: b.rect.height }
								: narrow
									? { paddingLeft: showRail ? FAVORITES_RAIL_WIDTH : GAP }
									: undefined
					}
					// A click into a group brings its tab to the front of the window. Not a focus: a conversation that comes
					// into view focuses its input by itself, which would take the window from the tab just moved.
					onPointerDownCapture={b.g ? () => s.focus !== b.g!.id && s.focusGroup(b.g!.id) : undefined}
				>
					{b.item ? <Body item={b.item} /> : s.loadingWorkspace ? <PaneFrame><ConversationSkeleton /></PaneFrame> : <NoTab />}
				</div>
			))}
			{sheets ? (
				// Below ROOM each panel supplies its own sheet. A squeezed wide window still has
				// docked panels, so keep their tabs and Close controls together in one sheet.
				!pane ? null : s.sheets ? <Body item={PANE[pane]} /> : (
					<SideSheet slot="pane-sheet" sheet title={tabLabel(PANE[pane])} onClose={() => (pane === "code" && s.designFullscreen ? s.setDesignFullscreen(false) : s.close(pane))} bar={<TabRow items={panes.map((which) => PANE[which])} front={PANE[pane]} />}>
						<Body item={PANE[pane]} />
					</SideSheet>
				)
			) : at ? (
				<>
					{at.handles.map((h) => {
						const after = dock.findNode(tree, h.split);
						const panes = after?.kind === "split" ? dock.itemsOf(after.children[h.index + 1]).map(paneOf).filter(Boolean).join(" ") : "";
						return <Edge key={`${h.split}:${h.index}`} h={h} next={panes || undefined} />;
					})}
					{dragging ? byId.map((g) => <DropZones key={g.id} group={g.id} rect={bodyOf(g.id)!} sides={at.sides.get(g.id)!} area={area!} />) : null}
				</>
			) : null}
		</div>
	);
	return (
		<div ref={measure} className="relative flex min-h-0 min-w-0 flex-1">
			{content}
			<AttentionDrawer sheet={overlay} />
		</div>
	);
}

/** What the side bar's stock parts are told, whichever way the window is laid out. */
function SidebarSignals() {
	const s = useModel(store);
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	// The menu's Toggle Sidebar (⌘B) follows the same cycle as clicking the sidebar button.
	useSignal("sidebar", () => {
		if (!isMobile) {
			s.cycleSidebar();
			return;
		}
		const state = s.sidebarCycleState(openMobile);
		applyMobileSidebarState(nextSidebarCycleState(state, true), (open) => s.setFavoritesRail(open), setOpenMobile);
	});
	// The sheet of a narrow window is put away once another tab comes to the front (from the sheet, the palette,
	// a menu), and when the window gets wide. A click on the conversation already in front puts it away too (ConversationRow).
	useEffect(() => setOpenMobile(false), [s.active?.id, isMobile, setOpenMobile]);
	return null;
}

function NoTab() {
	const s = store;
	const main = s.agents.find((a) => a.main) ?? s.agents[0];
	const [drop, setDrop] = useState(false);
	// A window with no tab has no row to drop a tab on: the whole of it takes a tab of another window.
	return (
		<div
			data-slot="no-tab"
			data-drop={drop || undefined}
			className="@container/notab flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto rounded-xl py-6 data-[drop]:bg-primary/15 data-[drop]:ring-2 data-[drop]:ring-primary/60 data-[drop]:ring-inset"
			onDragOver={(e) => {
				if (tabDragKind(e) !== "other") return;
				e.preventDefault();
				e.dataTransfer.dropEffect = "move";
				setDrop(true);
			}}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(false)}
			onDrop={(e) => {
				setDrop(false);
				if (tabDragKind(e) !== "other") return;
				e.preventDefault();
				void s.dropTab({ group: dock.groupsOf(s.dock)[0].id });
			}}
		>
			<div className="my-auto flex w-full flex-col items-center gap-6 px-4 @lg/notab:px-8">
				<Empty className="flex-none p-0">
					<EmptyHeader>
						<EmptyMedia variant="icon"><MessageSquareIcon /></EmptyMedia>
						<EmptyTitle>No tab is open</EmptyTitle>
						<EmptyDescription>Open something from the sidebar, or start something new.</EmptyDescription>
					</EmptyHeader>
					<EmptyContent className="flex-row flex-wrap justify-center">
						<ButtonGroup>
							<Button data-action="new-conversation" onClick={() => void s.newConversation()}>New conversation<Kbd className="hidden @xs/notab:inline-flex">{shortcut("⌘T")}</Kbd></Button>
							<DropdownMenu>
								<DropdownMenuTrigger render={<Button size="icon" data-action="new-more" aria-label="Start work or an automation" />}>
									<ChevronDownIcon />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="w-fit min-w-48">
									<DropdownMenuGroup>
										<DropdownMenuLabel>Work</DropdownMenuLabel>
										<WorkItems />
									</DropdownMenuGroup>
									<DropdownMenuSeparator />
									<DropdownMenuGroup>
										<DropdownMenuLabel>Automations</DropdownMenuLabel>
										<AutomationItems />
									</DropdownMenuGroup>
								</DropdownMenuContent>
							</DropdownMenu>
						</ButtonGroup>
						{main ? <Button variant="outline" data-action="open-main" className="max-w-full" onClick={() => void s.openTab(main.id, "main")}><span className="truncate">Open {main.id}</span></Button> : null}
					</EmptyContent>
				</Empty>
				<WhatsNew />
			</div>
		</div>
	);
}

// ---- what lies over the window for a moment --------------------------------------------------------------

function Help({ close }: { close: () => void }) {
	const keys: Array<[string, string]> = [
		["↩", "Send. If the agent is working, it reads the message at the next step"],
		["⌥↩", "Send, but hold the message until the agent is done"],
		["⌘↩", "Ask a quick side question (/btw) without interrupting or saving to history"],
		["⇧↩", "New line"],
		["↑ ↓", "Earlier messages, while the message box is empty"],
		["esc", "Stop what the agent is doing"],
		["⇧⇥", "Next mode for this agent, while the message box is empty"],
		["@", "Mention a file in the conversation's folder"],
		["/", "Commands, as in the terminal UI"],
		["⌘K", "Search everything by name"],
		[navShortcut("back"), "Go back"],
		[navShortcut("forward"), "Go forward"],
		["⌘1 … ⌘9", "Go to that tab"],
		["⌃⇥", "Next tab"],
	];
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl">
				<DialogHeader className="shrink-0">
					<DialogTitle>Keys and commands</DialogTitle>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex min-h-0 min-w-0 flex-1 flex-col wrap-break-word *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<dl className="flex flex-col gap-1.5 px-4 text-xs select-text">
							{keys.map(([k, about]) => (
								<div key={k} className="flex items-baseline gap-3">
									<dt className="w-24 flex-none"><Kbd>{shortcut(k)}</Kbd></dt>
									<dd className="text-muted-foreground">{about}</dd>
								</div>
							))}
							{COMMANDS.filter((c) => !c.available || c.available()).map((c) => (
								<div key={c.name} className="flex items-baseline gap-3">
									<dt className="w-24 flex-none font-mono">/{c.name}</dt>
									<dd className="text-muted-foreground">{c.about}{c.keys ? <> <Kbd>{shortcut(c.keys)}</Kbd></> : null}</dd>
								</div>
							))}
						</dl>
					</ScrollContent>
				</ScrollArea>
				<DialogFooter className="shrink-0">
					<Button variant="outline" onClick={close}>Close</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The foot of the side bar for a newer app (`Store.updatePhase`): the wait and its call-off, Restart to update, installing/downloading, or the release's page. */
function UpdateButton({ update: u }: { update: UpdatePhase }) {
	const s = useModel(store);
	switch (u.phase) {
		case "waiting":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton data-update={u.phase} data-version={u.version} onClick={() => s.cancelUpdateWait()} />}><HourglassIcon /><span className="min-w-0 flex-1 truncate">Restarts when the work is done</span><XIcon /></TooltipTrigger><TooltipContent>{`Pine ${u.version} will be installed once no conversation is working. Click to cancel the wait. The update stays ready for the next restart or quit.`}</TooltipContent></HoverTooltip>;
		case "ready":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton variant="outline" data-update={u.phase} data-version={u.version} onClick={() => void s.restartToUpdate()} />}><RotateCwIcon /><span className="min-w-0 flex-1 truncate">Restart to update</span></TooltipTrigger><TooltipContent>{`${u.interrupted ? "The previous update was interrupted because Pine reopened before it finished. " : ""}Pine ${u.version} is downloaded. Pine will quit, replace this app (${u.mine}) in the background and reopen when ready.`}</TooltipContent></HoverTooltip>;
		case "installing":
			return <SidebarMenuButton disabled data-update={u.phase} data-version={u.version}><HourglassIcon /><span className="min-w-0 flex-1 truncate">Installing Pine {u.version}…</span></SidebarMenuButton>;
		case "downloading":
			return <SidebarMenuButton disabled data-update={u.phase} data-version={u.version}><DownloadIcon /><span className="min-w-0 flex-1 truncate">Downloading Pine {u.version}…</span></SidebarMenuButton>;
		case "link":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton variant="outline" data-update={u.phase} data-version={u.version} onClick={() => void bridge.open(u.url)} />}><ArrowUpIcon /><span className="min-w-0 flex-1 truncate">Pine {u.version} is available</span><ExternalLinkIcon /></TooltipTrigger><TooltipContent>{`${u.reason ? `${u.reason} ` : ""}This is Pine ${u.mine}. Click to open the release page on GitHub in your browser. The new app is ${newApp().what} there: ${newApp().how}.`}</TooltipContent></HoverTooltip>;
	}
}

/**
 * After "Check for Updates…" found a newer app: ready to install with a restart, waiting for the
 * work to end before it restarts (the wait can be called off there), installing/downloading, or
 * where it is when the app does not update itself (the setting off, a checkout, a download that failed).
 */
function UpdateAsk() {
	const s = useModel(store);
	const u = s.updatePhase;
	const close = () => ((s.updateAsk = false), s.touch());
	if (!u) return null;
	const title = { link: `Pine ${u.version} is available`, waiting: `Pine ${u.version} is ready`, ready: `Pine ${u.version} is ready`, installing: `Installing Pine ${u.version}`, downloading: `Downloading Pine ${u.version}` }[u.phase];
	const text = {
		link: `This is Pine ${u.mine}. The new app is ${newApp().what} on the release page on GitHub: ${newApp().how}.`,
		waiting: `This is Pine ${u.mine}. Pine will restart to update once no conversation is working. Cancel the wait to keep working on this version. The update stays ready for the next restart or quit.`,
		ready: `${u.interrupted ? "The previous update was interrupted because Pine reopened before it finished. " : ""}This is Pine ${u.mine}. When you restart to update, Pine quits, replaces this app in the background and reopens when ready — wait a moment instead of reopening it manually. You can also quit whenever you like, and the update is installed then.`,
		installing: `This is Pine ${u.mine}. Pine ${u.version} is still being installed in the background.`,
		downloading: `This is Pine ${u.mine}. The new app is downloading in the background. "Restart to update" appears at the bottom of the sidebar when it is ready.`,
	}[u.phase];
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden wrap-anywhere sm:max-w-lg" data-dialog="update" data-update={u.phase} data-version={u.version}>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						{u.phase === "link" && u.reason ? <DialogDescription className="select-text">{u.reason}</DialogDescription> : null}
						<DialogDescription className="select-text">{text} Your pine home, with your agents, conversations and settings, stays as it is.</DialogDescription>
					</DialogHeader>
					{u.phase === "link" ? <p className="cursor-auto font-mono text-xs text-muted-foreground select-text">{u.url}</p> : null}
				</div>
				<DialogFooter className="shrink-0">
					<Button variant="outline" data-action="close" onClick={close}>{u.phase === "link" || u.phase === "ready" ? "Not now" : "Close"}</Button>
					{u.phase === "link" ? <Button data-action="release-page" onClick={() => (void bridge.open(u.url), close())}><ExternalLinkIcon data-icon="inline-start" />Open the release page</Button> : null}
					{u.phase === "ready" ? <Button data-action="restart" onClick={() => void s.restartToUpdate()}><RotateCwIcon data-icon="inline-start" />Restart to update</Button> : null}
					{u.phase === "waiting" ? <Button variant="outline" data-action="cancel-wait" onClick={() => s.cancelUpdateWait()}><XIcon data-icon="inline-start" />Cancel the wait</Button> : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * After the first pairing, where a web app on the home screen keeps this browser's key (machines.ts
 * `homeScreenKeeps`): the suggestion to put it there. Made once; closing it closes it for good.
 */
function HomeScreenTip() {
	const s = useModel(store);
	const close = () => ((s.homeScreen = false), s.touch());
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden wrap-anywhere sm:max-w-lg" data-slot="home-screen-tip">
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
					<DialogHeader>
						<DialogTitle>Add Pine to your home screen</DialogTitle>
						<DialogDescription className="select-text">In your browser's menu, choose Add to Home screen. Pine then opens like an app and connects to {s.service.host ? s.nameOf(s.service.host) : "your computer"} automatically. It keeps this browser's key, so you do not have to pair again.</DialogDescription>
					</DialogHeader>
				</div>
				<DialogFooter className="shrink-0">
					<Button onClick={close}>Got it</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * What pine has to tell or ask at a start, one notice at a time (src/notices.ts): the browser the web tools
 * drive is not here in the build this pine needs, its extension for the owner's own browser can be had, a new
 * view came. The words are pine's; what a yes does is the store's. While the browser is fetched, the notice
 * stays with what the download prints.
 */
function StartNotice({ notice }: { notice: Notice }) {
	const s = useModel(store);
	const busy = notice.action?.do === "fetch-browser" && s.browserFetching;
	const later = () => void s.noticeLater(notice.id);
	return (
		<Dialog open onOpenChange={(open) => open || busy || later()}>
			<DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden wrap-anywhere sm:max-w-xl" data-dialog="notice" data-notice={notice.id} data-kind={notice.kind}>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{notice.title}</DialogTitle>
						<DialogDescription className="select-text">{notice.text}</DialogDescription>
					</DialogHeader>
					{busy && s.initLines.length ? <Printed sm className="min-h-16" text={s.initLines.slice(-12).join("\n")} /> : null}
				</div>
				<DialogFooter className="shrink-0">
					<Button variant="outline" data-action="later" disabled={busy} onClick={later}>{notice.kind === "news" ? "Got it" : "Not now"}</Button>
					{notice.action ? (
						<Button data-action="act" data-create={notice.action.do === "own-browser" || notice.action.do === "fetch-browser" ? "" : undefined} disabled={busy} onClick={() => void s.noticeAct(notice.id)}>
							{busy ? <><Pulse label="Loading" data-icon="inline-start" />Downloading…</> : <>{notice.action.url ? <ExternalLinkIcon data-icon="inline-start" /> : null}{notice.action.label}</>}
						</Button>
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const SIDE_KEY = "pine.sidebar.width";
const SIDE_WIDTH = 280;
// Room for the Mac's window buttons, the top bar's integrated picker + activity stack, and the collapse button.
export const SIDE_MIN = 240;
const SIDE_MAX = 460;
// Keeps the main conversation/dock column at least as wide as one pane's floor when dragging the sidebar wider (`SIDE_MIN + MAIN_MIN <= 768`).
export const MAIN_MIN = PANE_MIN;

function saveSideWidth(px: number) {
	store.setPanelWidth("sidebar", px);
	if (typeof bridge.windowLayout !== "function") localStorage.setItem(SIDE_KEY, String(px));
}

/**
 * Wide-window workspace layout: pins the sidebar toggle and history arrows at top-left so they never move or
 * duplicate across all four cycle states, and smoothly animates the favorites icon rail (`0 ↔ 52px`) and
 * left sidebar column (`0 ↔ sideWidth`) in lockstep with the main dock area.
 */
function DesktopWorkspaceLayout() {
	const s = useModel(store);
	const calling = useOffscreenCalling(s.activity(), (id) => s.agentActiveSessions(id));
	const shellRef = useRef<HTMLDivElement>(null);
	const [shellWidth, setShellWidth] = useState(0);
	useLayoutEffect(() => {
		const el = shellRef.current;
		if (!el) return;
		const update = (w: number) => setShellWidth((prev) => (prev === w ? prev : w));
		update(el.getBoundingClientRect().width);
		const ro = new ResizeObserver(([entry]) => update(entry.contentRect.width));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const column = s.sidebar;
	const rail = s.favoritesRail;
	const columnPresence = useAnimatedPresence(column, 220);
	const railPresence = useAnimatedPresence(rail, 220, "transform");

	const savedSideWidth = Math.min(SIDE_MAX, Math.max(SIDE_MIN, s.widthOf("sidebar") ?? (Number(localStorage.getItem(SIDE_KEY)) || SIDE_WIDTH)));
	const [preferredWidth, setPreferredWidth] = useState(savedSideWidth);
	const prevSavedWidth = useRef(savedSideWidth);
	if (prevSavedWidth.current !== savedSideWidth) {
		prevSavedWidth.current = savedSideWidth;
		setPreferredWidth(savedSideWidth);
	}
	const [resizing, setResizing] = useState(false);
	const railExtra = rail ? FAVORITES_RAIL_WIDTH : 0;
	const maxAllowed = shellWidth > 0 ? Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.floor(shellWidth - railExtra - MAIN_MIN))) : SIDE_MAX;
	const sideWidth = Math.min(maxAllowed, Math.max(SIDE_MIN, preferredWidth));

	const commitSideWidth = (px: number) => {
		const clamped = Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(px)));
		prevSavedWidth.current = clamped;
		setPreferredWidth(clamped);
		saveSideWidth(clamped);
	};

	const leftShellWidth = columnPresence.shown
		? (railPresence.shown ? FAVORITES_RAIL_WIDTH + sideWidth : sideWidth)
		: (railPresence.shown ? FAVORITES_RAIL_WIDTH : GAP);

	const drag = useRef<{ pointer: number; startX: number; startWidth: number; width: number }>(undefined);
	const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
		const held = drag.current;
		if (!held || held.pointer !== e.pointerId) return;
		if (e.type === "pointermove" || e.type === "pointerup") {
			held.width = Math.min(maxAllowed, Math.max(SIDE_MIN, Math.round(held.startWidth + (e.clientX - held.startX))));
		}
		if (e.type === "pointermove") {
			setPreferredWidth(held.width);
			return;
		}
		drag.current = undefined;
		setResizing(false);
		commitSideWidth(held.width);
	};

	return (
		<div ref={shellRef} className="relative flex min-h-0 min-w-0 flex-1">
			<div
				id="sidebar-panel"
				data-slot="sidebar-shell"
				data-sidebar={columnPresence.mounted ? "sidebar" : undefined}
				data-sidebar-open={columnPresence.shown || undefined}
				data-rail-open={railPresence.shown || undefined}
				data-resizing={resizing || undefined}
				style={{ width: leftShellWidth }}
				className="relative flex h-full flex-none flex-col overflow-hidden bg-transparent text-sm text-sidebar-foreground"
			>
				{/* Shared 48px top cap across the rail + sidebar list. Only the area to the right of the pinned controls
				    carries `-webkit-app-region: drag`, so Electron never maps the sidebar toggle or history arrows as draggable. */}
				<div
					data-slot={columnPresence.mounted ? "sidebar-header" : undefined}
					className="flex h-12 flex-none items-center pr-2"
				>
					{columnPresence.mounted ? (
						<div
							data-slot="sidebar-header-content"
							data-state={columnPresence.shown ? "open" : "closed"}
							inert={!column ? true : undefined}
							className="ml-[calc(var(--spacing-window-buttons)+5.25rem)] flex h-full min-w-0 flex-1 items-center pt-2.5 pb-1.5 [-webkit-app-region:drag]"
						>
							<SidebarActivity calling={calling} onOpenCalling={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} noDrag />
						</div>
					) : null}
				</div>

				<div className="relative flex min-h-0 min-w-0 flex-1">
					<div
						data-slot="favorites-rail-shell"
						data-rail-composited=""
						data-state={railPresence.shown ? "open" : "closed"}
						inert={!rail ? true : undefined}
						className="absolute inset-y-0 left-0 flex w-[52px] flex-none overflow-x-clip"
						onTransitionEnd={railPresence.onTransitionEnd}
					>
						{railPresence.mounted ? (
							<div
								data-slot="favorites-rail-inner"
								data-state={railPresence.shown ? "open" : "closed"}
								className="flex min-h-0 w-[52px] flex-none"
							>
								<StatusSurfaceActive value={rail}>
									<FavoritesRail standalone={!column} />
								</StatusSurfaceActive>
							</div>
						) : null}
					</div>

					<div
						data-slot="sidebar-list-shell"
						data-state={columnPresence.shown ? "open" : "closed"}
						data-rail-offset={railPresence.shown || undefined}
						data-resizing={resizing || undefined}
						inert={!column ? true : undefined}
						style={{ width: columnPresence.shown ? sideWidth : 0 }}
						className="flex min-h-0 flex-none overflow-hidden"
						onTransitionEnd={columnPresence.onTransitionEnd}
					>
						{columnPresence.mounted ? (
							<div
								data-slot="sidebar-list-inner"
								data-state={columnPresence.shown ? "open" : "closed"}
								style={{ width: sideWidth }}
								className="flex min-h-0 flex-none flex-col"
							>
								<StatusSurfaceActive value={column}>
									<SidebarColumnContent />
								</StatusSurfaceActive>
							</div>
						) : null}
					</div>
				</div>
			</div>

			{column ? (
				<div
					data-slot="sidebar-resize-handle"
					data-separator={resizing ? "active" : undefined}
					role="separator"
					tabIndex={0}
					aria-orientation="vertical"
					aria-label="Resize sidebar"
					aria-valuemin={SIDE_MIN}
					aria-valuemax={maxAllowed}
					aria-valuenow={sideWidth}
					title="Drag to resize the sidebar"
					className="relative z-10 -mx-1 w-2 flex-none cursor-col-resize touch-none outline-none before:pointer-events-none before:absolute before:inset-y-2 before:left-1/2 before:w-0.5 before:-translate-x-1/2 before:rounded-full before:transition-colors hover:before:bg-ring/50 focus-visible:before:bg-ring data-[separator=active]:before:bg-ring"
					onPointerDown={(e) => {
						if (e.button !== 0 || drag.current) return;
						e.preventDefault();
						e.currentTarget.setPointerCapture(e.pointerId);
						drag.current = { pointer: e.pointerId, startX: e.clientX, startWidth: sideWidth, width: sideWidth };
						setResizing(true);
					}}
					onPointerMove={onResizeMove}
					onPointerUp={onResizeMove}
					onPointerCancel={onResizeMove}
					onLostPointerCapture={onResizeMove}
					onDoubleClick={() => commitSideWidth(SIDE_WIDTH)}
					onKeyDown={(e) => {
						const step = e.shiftKey ? 80 : 20;
						let next: number | undefined;
						if (e.key === "ArrowLeft") next = Math.max(SIDE_MIN, sideWidth - step);
						else if (e.key === "ArrowRight") next = Math.min(maxAllowed, sideWidth + step);
						else if (e.key === "Home") next = SIDE_MIN;
						else if (e.key === "End") next = maxAllowed;
						if (next === undefined) return;
						e.preventDefault();
						commitSideWidth(next);
					}}
				/>
			) : null}

			<div id="main" className="flex min-h-0 min-w-0 flex-1">
				<SidebarSignals />
				<DockArea
					column={column}
					railOnly={!column && rail}
					narrow={false}
					columnShown={columnPresence.shown}
					railShown={railPresence.shown}
					resizing={resizing}
				/>
			</div>

			{/* Pinned top-left chrome: placed last in DOM with explicit `no-drag` and no underlying `drag` region so
			    Electron always delivers clicks cleanly across all 4 sidebar states and mid-animation. */}
			<div
				data-slot="window-leading-controls"
				className="absolute top-2.5 left-window-buttons z-20 flex h-8 items-center gap-1 [-webkit-app-region:no-drag]"
			>
				<SidebarCycleButton className="[-webkit-app-region:no-drag]" tooltipSide="bottom" tooltipAlign="start" />
				<HistoryNav noDrag />
			</div>
		</div>
	);
}

/** Connects `ShareDialog` to the live store's agents, conversations, and active chat tab. */
function ShareTargetHost() {
	const s = useModel(store);
	const share = s.pendingShare;
	const firstImage = share?.files?.find((f) => f.mime.startsWith("image/"));
	const [previewUrl, setPreviewUrl] = useState<string | undefined>(undefined);
	useEffect(() => {
		if (!share || !firstImage) {
			setPreviewUrl(undefined);
			return;
		}
		let cancelled = false;
		let created: string | undefined;
		void s.readSharedFile(share.id, firstImage.id).then((data) => {
			if (cancelled || !data) return;
			try {
				created = URL.createObjectURL(new Blob([bytesOf(data)], { type: firstImage.mime }));
				setPreviewUrl(created);
			} catch {
				// Preview is optional; the share still attaches cleanly.
			}
		});
		return () => {
			cancelled = true;
			if (created) URL.revokeObjectURL(created);
		};
	}, [s, share?.id, firstImage?.id, firstImage?.mime]);
	if (!share) return null;
	const active = s.active?.kind === "chat" ? s.active : undefined;
	const seen = new Set<string>();
	const conversations: ShareConversationOption[] = [];
	if (active) {
		const key = `${active.agent}:${active.session}`;
		seen.add(key);
		conversations.push({
			agent: active.agent,
			session: active.session,
			title: s.titleKnown(active.agent, active.session) ? s.titleOf(active.agent, active.session) : active.draftSetup ? "New conversation" : active.session,
			folder: active.folder,
			last: Date.now(),
			current: true,
		});
	}
	for (const a of s.agents) {
		for (const c of s.conversations.get(a.id) ?? []) {
			if (c.session.endsWith("~u")) continue;
			const key = `${a.id}:${c.session}`;
			if (seen.has(key)) continue;
			seen.add(key);
			conversations.push({
				agent: a.id,
				session: c.session,
				title: s.titleOf(a.id, c.session),
				folder: c.folder,
				last: c.last ?? 0,
			});
		}
	}
	return (
		<ShareDialog
			key={share.id}
			share={share}
			agents={s.agents}
			conversations={conversations}
			activeAgent={s.agentInFront()}
			previewUrl={previewUrl}
			busy={s.applyingShare}
			onPick={(dest) => void s.applyShare(dest)}
			onCancel={() => s.dropShare()}
		/>
	);
}

export function App() {
	const guestShare = bridge.initialState?.guestShare;
	if (guestShare) return <GuestConversation initial={guestShare} />;
	return <OwnerApp />;
}

function OwnerApp() {
	const s = useModel(store);
	const [help, setHelp] = useState(false);
	useEffect(() => void s.boot(), [s]);
	useSignal("help", () => setHelp(true));
	// Browser / preview shortcuts mirroring the Electron menu accelerators, plus mouse side buttons.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.defaultPrevented) return;
			if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
				if (!macKeys(s.platform) && e.target instanceof Element && e.target.closest(".xterm")) return;
				e.preventDefault();
				s.toggleQuickAsk();
				return;
			}
			if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
				e.preventDefault();
				s.toggleAttention();
				return;
			}
			if (macKeys(s.platform)) {
				if (e.metaKey && !e.ctrlKey && (e.key === "[" || e.key === "]")) {
					e.preventDefault();
					void (e.key === "[" ? s.goBack() : s.goForward());
					return;
				}
				// Secondary VS Code / AZERTY-friendly shortcut (Ctrl+- / Ctrl+Shift+-), left to xterm when the terminal has focus.
				if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "-" || (e.shiftKey && e.key === "_"))) {
					if (e.target instanceof Element && e.target.closest(".xterm")) return;
					e.preventDefault();
					void (e.shiftKey ? s.goForward() : s.goBack());
				}
			} else if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
				e.preventDefault();
				void (e.key === "ArrowLeft" ? s.goBack() : s.goForward());
			}
		};
		// Mouse back/forward buttons on macOS and in browsers (Windows/Linux Electron handles them via `app-command`).
		const onMouseUp = (e: MouseEvent) => {
			if (e.button !== 3 && e.button !== 4) return;
			if (s.platform !== "darwin" && typeof bridge.newWindow === "function") return;
			e.preventDefault();
			void (e.button === 3 ? s.goBack() : s.goForward());
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("mouseup", onMouseUp);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("mouseup", onMouseUp);
		};
	}, [s]);
	// A file dropped outside a real drop target must neither navigate the window nor tell the OS
	// it was accepted: without `dropEffect = "none"`, macOS consumes floating screenshot drags and
	// discards them instead of saving them to Desktop.
	useEffect(() => {
		const over = (e: DragEvent) => {
			if (e.defaultPrevented) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
		};
		const drop = (e: DragEvent) => {
			if (!e.defaultPrevented) e.preventDefault();
		};
		window.addEventListener("dragover", over);
		window.addEventListener("drop", drop);
		return () => (window.removeEventListener("dragover", over), window.removeEventListener("drop", drop));
	}, []);
	const ready = (s.service.status === "ready" || s.reconnectingInPlace) && s.agents.length > 0 && s.opened;
	const showWorkspace = ready || s.connecting;
	const tab = s.active;
	const tabLabel = !ready || !tab ? undefined : tab.kind === "events" ? "Events" : tab.kind === "settings" ? "Settings" : tab.kind === "manual" ? "Manual" : tab.kind === "files" ? "Files" : tab.kind === "view" ? (s.view ? `Views · ${s.view}` : "Views") : tab.kind === "task" ? `${tab.agent} #${tab.task}` : tab.kind === "live-share" ? (() => { const rs = s.remoteShareOf(tab.liveShareId ?? tab.session); return rs ? `${rs.hostName} · ${rs.title}` : tab.agent; })() : tab.kind === "peer-chat" ? `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}` : !s.hasTitle(tab.agent, tab.session) ? tab.agent : `${tab.agent} · ${s.titleKnown(tab.agent, tab.session) ? s.titleOf(tab.agent, tab.session) : tab.session}`;
	const envLabel = s.remote ?? (isLocalHome(s.service.host) ? (s.service.status === "ready" ? s.service.label : s.nameOf(s.service.host!)) : undefined);
	const windowTitle = [tabLabel, envLabel, "Pine"].filter(Boolean).join(" — ");
	useEffect(() => {
		document.title = windowTitle;
	}, [windowTitle]);
	// Narrower than stock's breakpoint (Tailwind's `md`), the side bar lies over the page instead of beside it, as stock's
	// own sheet. (The panel beside a conversation does the same below `lg`: CodePanel.tsx.)
	const narrow = useIsMobile();
	// The window itself: one continuous surface behind the sidebar, top tab bar, and panel gutters.
	// When a backdrop material is active it uses --sidebar (frosted glass); otherwise solid --muted.
	return (
		<div className={cn("flex h-full text-sm", s.translucent ? "bg-sidebar" : "bg-muted")}>
			{!showWorkspace ? (
				<Gate />
			) : (
				// The stock provider follows the model: its own ⌘B, where the page gets the key before the menu, cycles
				// through closed → sidebar → sidebar + favorites rail → favorites rail only → closed. Its height is the window's (h-full),
				// not the stock min-h-svh: on a phone the page ends above the home indicator and the keyboard, short of the screen.
				<SidebarProvider className="min-h-0" open={s.sidebar} onOpenChange={() => s.cycleSidebar()}>
					{narrow ? (
						<>
							<Sidebar />
							<div id="main" className="flex min-h-0 min-w-0 flex-1">
								<SidebarSignals />
								<DockArea column={false} railOnly={s.favoritesRail} narrow />
							</div>
						</>
					) : (
						<DesktopWorkspaceLayout />
					)}
				</SidebarProvider>
			)}
			{s.notice ? <StartNotice key={s.notice.id} notice={s.notice} /> : null}
			{s.updateAsk ? <UpdateAsk /> : null}
			{s.homeScreen ? <HomeScreenTip /> : null}
			{s.pairAsk ? <PairConfirm key={s.pairAsk.link} link={s.pairAsk} device={s.device} onPair={() => void s.confirmPair()} onCancel={() => s.dropPair()} /> : null}
			{ready && s.pendingShare ? <ShareTargetHost /> : null}
			{s.picker ? <PickDialog key={s.picker.title} p={s.picker} /> : null}
			{s.confirmAsk ? (
				<ConfirmDialog
					open
					onOpenChange={(open) => {
						if (!open) s.confirmAsk?.done(false);
					}}
					title={s.confirmAsk.title}
					description={s.confirmAsk.description}
					confirmLabel={s.confirmAsk.confirmLabel}
					confirmAction={s.confirmAsk.confirmAction}
					onConfirm={() => s.confirmAsk?.done(true)}
				/>
			) : null}
			{s.publishing ? <PublishDialog /> : null}
			{/* A new agent is met in its conversation: once made, that opens in a tab, wherever the dialog was opened from. */}
			<ThingDialog />
			{s.newAgent ? <NewAgent close={() => ((s.newAgent = false), s.touch())} made={(id) => ((s.newAgent = false), s.touch(), void s.openTab(id, "main"))} /> : null}
			{s.palette ? <Palette /> : null}
			{s.quickAsk ? <QuickAskDialog /> : null}
			<ConversationPreviewHoverHost />
			{help ? <Help close={() => setHelp(false)} /> : null}
		</div>
	);
}
