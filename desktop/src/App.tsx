// The window: the list of agents and conversations at the side, the tabs along the top, one
// conversation in the middle with its panel, and whatever lies over them for a moment (a list
// to pick from, a question, the palette).
import { AppWindowIcon, ArrowUpIcon, AudioLinesIcon, BellIcon, BookOpenIcon, CodeXmlIcon, DownloadIcon, HourglassIcon, RotateCwIcon, RadarIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsUpDownIcon, LaptopIcon, ServerIcon, ExternalLinkIcon, FolderIcon, FolderTreeIcon, ListIcon, MenuIcon, MessageSquareIcon, PlusIcon, SettingsIcon, StarIcon, TerminalSquareIcon, TriangleAlertIcon, UnplugIcon, XIcon } from "lucide-react";
import { useMediaQuery, useResizeObserver } from "usehooks-ts";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Field, FieldGroup } from "@/components/ui/field";
import { Component, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { Conversation, ConversationSkeleton } from "./Conversation.tsx";
import { Events } from "./Events.tsx";
import { type Beside, PANE, paneOf, ROOM, store, type UpdatePhase, useModel, useSignal } from "./model.ts";
import * as dock from "./dock.ts";
import { ViewAside } from "./View.tsx";
import { Breakable, MachineList, NewAgent, Settings, ThingDialog } from "./Settings.tsx";
import { HomeFiles } from "./HomeFiles.tsx";
import { Manual } from "./Manual.tsx";
import { computerWord, firstScreen, isLocalHome, isPaired, isPeerHost, localHomeOf, noMachineSaid, peerHostOf } from "./machines.ts";
import { AttentionDrawer, AttentionTrigger } from "./Attention.tsx";
import { Palette } from "./Palette.tsx";
import { PairConfirm } from "./Pairing.tsx";
import { PickDialog } from "./PickDialog.tsx";
import { PublishDialog } from "./PublishDialog.tsx";
import { ShareDialog, type ShareConversationOption } from "./ShareDialog.tsx";
import { macKeys, newApp, shortcut, tilde, until } from "./text.ts";
import { type NavEntry, type NavHistoryItem, navShortcut } from "./nav-history.ts";
import { LABELS } from "./settings-index.ts";
import { onPick } from "./lists.tsx";
import { Logo } from "@/components/logo";
import { ConversationPreviewHoverHost } from "@/components/conversation-preview";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { ActivityRow } from "@/components/activity-row";
import { WhatsNew } from "@/components/whats-new";
import { LensHeader, SidebarActivity } from "./sidebar/header.tsx";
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
import { Sidebar as SidebarRoot, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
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

export function Sidebar() {
	const s = useModel(store);
	const update = s.updatePhase;
	const older = s.service.status === "ready" && s.service.olderThan ? s.service : undefined;
	const { isMobile } = useSidebar();
	const calling = s.activity();
	const header = useRef<HTMLDivElement>(null);
	const [compact, setCompact] = useState(true);
	// A full hint needs 144px beside the 28px button, plus the tooltip gap.
	useResizeObserver({ ref: header as React.RefObject<HTMLDivElement>, onResize: ({ width }) => setCompact((width ?? 0) < 180) });
	// On a Mac the sheet has a free edge on the right. In a column, activity sits flush against Hide.
	const hintRight = isMobile && s.platform === "darwin" && calling.length > 0;
	const activity = <SidebarActivity calling={calling} onOpenCalling={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} hintRight={hintRight} noDrag={!isMobile} />;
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
	// shadcn's stock Sidebar. In a wide window it is fixed in its place (the panel around it sets its width),
	// its background left to the window behind it, which is the system's material on a Mac. Only its top `h-12`
	// bar moves the window — not the whole sidebar — so the scrollable list never leaks clipped `no-drag` rows
	// over the title bar (Electron 44+) and section headers, gaps, and scrollbars never steal wheel scrolling.
	// In a narrow one it is stock's own sheet over the page (`offcanvas` on a phone-wide window), opened by the
	// same button and key.
	return (
		<SidebarRoot collapsible={isMobile ? "offcanvas" : "none"} className="w-full min-w-0 bg-transparent text-sm">
			<SidebarHeader ref={header} className={cn("h-12 flex-none flex-row items-center gap-0.5 pt-2.5 pr-2 pb-1.5 pl-window-buttons", !isMobile && "[-webkit-app-region:drag]")}>
				{/* Focus Hide first when the sidebar opens as a sheet. */}
				{!isMobile && <HistoryNav noDrag />}
				{!isMobile && activity}
				<HoverTooltip disabled={calling.length > 0 && !hintRight}>
					<TooltipTrigger render={<SidebarTrigger className={cn("flex-none", isMobile ? "order-last" : "[-webkit-app-region:no-drag]")} aria-label="Hide the sidebar" />} />
					<TooltipContent side={hintRight ? "right" : "left"}>{hintRight || (!isMobile && compact) ? "Hide" : "Hide the sidebar"}<Kbd>{shortcut("⌘B")}</Kbd></TooltipContent>
				</HoverTooltip>
				{isMobile && activity}
			</SidebarHeader>
			<SidebarHeader className="pt-0.5">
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
	// Paired owner computers reached over P2P (excluding ones already listed via their SSH host).
	const ownerPeers = s.local
		? (s.peersStatus?.peers ?? []).filter((p) => p.trust === "owner" && !(p.sshHost && s.prefs.hosts.includes(p.sshHost)))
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
	if (which === "view") return <>View{s.view ? ` · ${s.view}` : null}</>;
	return <>Code panel{tab ? <> · {!s.hasTitle(tab.agent, tab.session) ? tab.agent : <>{tab.agent} · <Title agent={tab.agent} session={tab.session} /></>}</> : null}</>;
}

/**
 * What a tab shows of itself: its icon (or what calls for the owner: a question, work, something unread) and its name.
 * Drawn on the tab and on its line in the tab list.
 */
function TabFace({ item }: { item: string }) {
	const s = store;
	const tab = s.tabOf(item);
	useModel(tab ?? s);
	const pane = paneOf(item);
	if (!tab && !pane) return null;
	return (
		<>
			<span data-slot="tab-icon" className="grid size-5 flex-none place-items-center">
				{!tab ? (pane === "code" ? <CodeXmlIcon /> : <RadarIcon />) : s.waits(tab) ? <StatusMark standing="waits" data-waiting="" /> : s.isWorking(tab) ? <StatusMark standing="working" /> : tab.isQueued ? <StatusMark standing="queued" /> : tab.kind === "chat" && s.standing(tab.agent, [tab.session]) === "failed" ? <StatusMark standing="failed" /> : tab.unread ? <StatusMark standing="unread" /> : tab.kind === "events" ? <AudioLinesIcon /> : tab.kind === "settings" ? <SettingsIcon /> : tab.kind === "manual" ? <BookOpenIcon /> : tab.kind === "files" ? <FolderTreeIcon /> : tab.kind === "task" ? <ListIcon /> : <AgentAvatar agent={s.sidebarAgent(tab.agent) ?? { id: tab.agent }} size="sm" className="data-[size=sm]:size-5" />}
			</span>
			<span data-slot="tab-name" className="flex-1 truncate">
				{pane ? <PaneLabel which={pane} /> : tab!.kind === "events" ? "Events" : tab!.kind === "settings" ? "Settings" : tab!.kind === "manual" ? "Manual" : tab!.kind === "files" ? "Files" : tab!.kind === "task" ? <>{tab!.agent} #{tab!.task}</> : !s.hasTitle(tab!.agent, tab!.session) ? tab!.agent : <>{tab!.agent} · <Title agent={tab!.agent} session={tab!.session} /></>}
			</span>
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
	const pane = paneOf(item);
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
					data-agent={tab?.kind === "chat" ? tab.agent : undefined}
					data-session={tab?.kind === "chat" ? tab.session : undefined}
					data-kind={tab?.kind}
					data-pinned={kept || undefined}
					data-focus={focused || undefined}
					data-drop={drop || undefined}
					className={cn(
						"group/tab flex-initial justify-start gap-2 px-1 after:hidden @max-xs/title:gap-1 @max-xs/title:px-0.5",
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
					onAuxClick={(e) => e.button === 1 && close()}
					title={hoverPreview ? undefined : tab ? (tab.kind === "chat" ? `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}${tab.folder ? ` · ${tab.folder}` : ""}` : tab.kind === "task" ? `task #${tab.task}` : tab.kind) : pane === "code" ? "Code panel: files, changes, terminal, browser and design for the most recent conversation" : "View: all of pine at a glance"}
				>
					<TabFace item={item} />
					{kept ? <StarIcon className="size-3! shrink-0 fill-current stroke-none text-warn" /> : null}
					{/* No stop of its own: a row of tabs is one stop, and ⌘W closes the tab in front. */}
					<Button variant="ghost" size="icon-xs" tabIndex={-1} data-action="close" aria-label={pane ? `Close the ${pane === "code" ? "code panel" : "view"}` : "Close this tab"} className={cn(canHover && "invisible group-hover/tab:visible group-focus-visible/tab:visible group-aria-selected/tab:visible")} onClick={(e) => (e.stopPropagation(), close())}><XIcon className="size-3" /></Button>
				</TabsTrigger>
			}
		/>
	);
}

/**
 * The menu at the right end of the window's top row: the code panel, view, events and home files, then settings and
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
					<DropdownMenuCheckboxItem data-window-menu="code" data-toggle="code" checked={s.shown("code")} disabled={!s.codeTab} closeOnClick onCheckedChange={() => s.toggle("code")}>
						<CodeXmlIcon />
						Code panel
						<DropdownMenuShortcut>{shortcut("⌥⌘B")}</DropdownMenuShortcut>
					</DropdownMenuCheckboxItem>
					{s.hasView ? (
						<DropdownMenuCheckboxItem data-window-menu="view" data-toggle="view" checked={s.shown("view")} closeOnClick onCheckedChange={() => s.toggle("view")}>
							<RadarIcon />
							View
							<DropdownMenuShortcut>{shortcut("⇧⌘O")}</DropdownMenuShortcut>
						</DropdownMenuCheckboxItem>
					) : null}
					<DropdownMenuCheckboxItem data-window-menu="attention" data-toggle="attention" checked={s.attentionOpen} disabled={waiting} closeOnClick onCheckedChange={() => s.toggleAttention()}>
						<BellIcon />
						Attention
						<DropdownMenuShortcut>{shortcut("⇧⌘N")}</DropdownMenuShortcut>
					</DropdownMenuCheckboxItem>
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
				) : entry.kind === "task" ? (
					<ListIcon />
				) : openTab && s.waits(openTab) ? (
					<StatusMark standing="waits" data-waiting="" />
				) : openTab && s.isWorking(openTab) ? (
					<StatusMark standing="working" />
				) : openTab?.isQueued ? (
					<StatusMark standing="queued" />
				) : s.standing(entry.agent, [entry.session]) === "failed" ? (
					<StatusMark standing="failed" />
				) : openTab?.unread ? (
					<StatusMark standing="unread" />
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
					/>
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
	const say = agent ? `New conversation with ${agent}` : "New conversation";
	return <HoverTooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" disabled={disabled} className={cn("shrink-0 text-muted-foreground", noDrag && "[-webkit-app-region:no-drag]")} onClick={() => (group && s.focusGroup(group), void s.newConversation())} aria-label={say} />}><PlusIcon /></TooltipTrigger><TooltipContent side="bottom">{say}<Kbd>{shortcut("⌘T")}</Kbd></TooltipContent></HoverTooltip>;
}

/** A tab's name as text, for the tab list's search: what its face shows. */
function tabLabel(item: string): string {
	const s = store;
	const pane = paneOf(item);
	if (pane) return pane === "code" ? "Code panel" : "View";
	const tab = s.tabOf(item);
	if (!tab) return item;
	if (tab.kind === "events") return "Events";
	if (tab.kind === "manual") return "Manual";
	if (tab.kind === "files") return "Files";
	if (tab.kind === "settings") return "Settings";
	if (tab.kind === "task") return `${tab.agent} #${tab.task}`;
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
		<Combobox<string> items={items} autoHighlight value={front ?? null} onValueChange={(item) => void (item && store.front(item))} itemToStringLabel={tabLabel}>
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
		let lastFade = "";
		let lastLimit = "";
		let frame: number | undefined;
		const maxTab = 13.75 * rem();
		const reveal = () => {
			const bounds = view.getBoundingClientRect();
			// Leave room for the edge fade, down to the list's own padding in the tightest strips.
			const inset = Math.max(3, Math.min(8, (bounds.width - 96) / 2));
			const nextFade = `${inset}px`;
			const inner = bounds.width - 2 * inset;
			// `--tab-limit` is only consumed inside `min(13.75rem, var(--tab-limit))`; cap it there so normal
			// desktop resizes do not mutate the property and force style/layout recalc on every pixel.
			const nextLimit = inner < maxTab ? `${Math.max(96, inner)}px` : "13.75rem";
			const target = keyboard?.matches(":focus-visible") ? keyboard : list.querySelector('[role=tab][aria-selected="true"]');
			const r = target?.getBoundingClientRect();
			if (nextFade !== lastFade) {
				lastFade = nextFade;
				view.style.setProperty("--scroll-fade-size", nextFade);
			}
			if (nextLimit !== lastLimit) {
				lastLimit = nextLimit;
				view.style.setProperty("--tab-limit", nextLimit);
			}
			if (!r) return;
			if (r.right > bounds.right - inset) view.scrollLeft += Math.ceil(r.right - bounds.right + inset);
			else if (r.left < bounds.left + inset) view.scrollLeft -= Math.ceil(bounds.left + inset - r.left);
			lastScroll = view.scrollLeft;
		};
		const schedule = () => {
			if (frame !== undefined) return;
			frame = requestAnimationFrame(() => {
				frame = undefined;
				reveal();
			});
		};
		reveal();
		const observer = new ResizeObserver((entries) => {
			if (entries.some((entry) => entry.target === view)) keyboard = undefined;
			else if (view.scrollLeft !== lastScroll) return;
			schedule();
		});
		observer.observe(view);
		observer.observe(list);
		// A pointer down on a nested Close must not move the target out from under the pointer.
		const onFocus = (e: FocusEvent) => {
			if (!(e.target instanceof Element && e.target.matches("[role=tab]:focus-visible"))) return;
			keyboard = e.target;
			reveal();
		};
		list.addEventListener("focusin", onFocus);
		return () => {
			if (frame !== undefined) cancelAnimationFrame(frame);
			observer.disconnect();
			list.removeEventListener("focusin", onFocus);
		};
	}, [front, order]);
	// The row and its end are one box, so that the end, which takes no room, takes no gap of the bar either.
	// Plain horizontal scroll container (no visible scrollbar) avoids Base UI ScrollArea's per-pixel
	// `setThumbSize` React re-renders while keeping `scroll-fade-x` and Electron's `no-drag` reset.
	return (
		<div data-slot="tab-row" className={cn("flex min-w-0 items-center", noDrag && "[-webkit-app-region:no-drag]")}>
			<div ref={strip} className={cn("relative flex min-h-0 min-w-0 flex-col", noDrag && "[-webkit-app-region:initial]")}>
				<div data-slot="scroll-area-viewport" className="size-full overflow-x-auto overflow-y-hidden rounded-[inherit] scroll-fade-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
					<div className={cn("min-w-0", items.length > 1 && "min-w-fit")}>
						<Tabs value={front ?? null} onValueChange={(item) => typeof item === "string" && store.front(item)}>
							<TabsList aria-label="Tabs" className="max-w-full gap-1">
								{items.map((item, i) => <DockTab key={item} item={item} row={items} index={i} grouped={Boolean(group)} end={end && i === items.length - 1} />)}
							</TabsList>
						</Tabs>
					</div>
				</div>
			</div>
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
const GroupBar = memo(function GroupBar({ g, top, left, right, column, drawer, ref }: { g: dock.Group; top: boolean; left: boolean; right: boolean; column: boolean; drawer: boolean; ref?: React.Ref<HTMLElement> }) {
	const s = useModel(store);
	const items = g.items.filter((i) => !paneOf(i) || (paneOf(i) === "view" ? s.hasView : true));
	const lead = top && left && !column;
	const tail = top && right;
	// The tab list's button and the new conversation's go together, side by side without the bar's gap, on a row that
	// holds a conversation: a row of the panes alone (two tabs at most) has neither, an empty row only the new conversation's.
	const talks = items.some((i) => !paneOf(i));
	// The bar has no padding: the last control ends on the edge of the pane's frame below, and the first tab starts the
	// tab list's own 3px inside the other, room for its focus ring.
	return (
		<header
			ref={ref}
			data-slot="group-bar"
			data-group={g.id}
			className={cn("@container/title flex flex-none items-center gap-1 text-sm", top ? "h-12 pt-2.5 pb-1.5 [-webkit-app-region:drag]" : "h-9", lead && "pl-[calc(var(--spacing-window-buttons)-6px)]", tail && s.platform !== "darwin" && !drawer && "pr-window-controls")}
		>
			{lead ? <HistoryNav noDrag /> : null}
			{lead ? <HoverTooltip><TooltipTrigger render={<SidebarTrigger className="shrink-0 [-webkit-app-region:no-drag]" aria-label="Show the sidebar" />} /><TooltipContent side="bottom">Show the sidebar<Kbd>{shortcut("⌘B")}</Kbd></TooltipContent></HoverTooltip> : null}
			{lead ? <ConnectionStatusButton /> : null}
			{lead ? <ActivityRow calling={s.activity()} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={96} align="start" className={items.length ? "@max-sm/title:hidden" : undefined} noDrag /> : null}
			{lead && s.connecting ? <ConnectingPill /> : null}
			<TabRow items={items} group={g.id} front={g.front} noDrag={top} />
			{talks || !items.length ? (
				<div className="flex shrink-0 items-center">
					{talks && items.length > 1 ? <TabListButton items={items} front={g.front} noDrag={top} /> : null}
					<NewConversationButton group={g.id} disabled={s.loadingWorkspace} noDrag={top} />
				</div>
			) : null}
			{/* Fill remaining top-row bar space as a drag handle without reserving a fixed gap when tabs overflow. */}
			{tail ? (
				<>
					<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
					<AttentionTrigger noDrag />
					<WindowControls />
				</>
			) : top ? (
				<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
			) : null}
		</header>
	);
});

/** A narrow window's one row: the side bar's button, every tab of the window, and the window's controls. */
export function TitleBar({ ref }: { ref?: React.Ref<HTMLElement> }) {
	const s = useModel(store);
	// Drawn again when the window crosses the width where the panes become sheets: what the icons say depends on it.
	useMediaQuery(ROOM);
	const { isMobile } = useSidebar();
	const column = s.sidebar && !isMobile;
	// This row runs to the window's edge, the pane's frame below stops `pr-1.5` short of it: the last control ends on that
	// frame's edge, and the first tab starts the tab list's own 3px inside its other, as in a group's bar.
	return (
		<header ref={ref} className={cn("@container/title flex h-12 flex-none items-center gap-1 pt-2.5 pb-1.5 text-sm [-webkit-app-region:drag]", s.platform === "darwin" ? "pr-1.5" : "pr-window-controls", !column && "pl-window-buttons")}>
			{column ? null : <HistoryNav noDrag />}
			{column ? null : <HoverTooltip><TooltipTrigger render={<SidebarTrigger className="shrink-0 [-webkit-app-region:no-drag]" aria-label="Show the sidebar" />} /><TooltipContent side="bottom">Show the sidebar<Kbd>{shortcut("⌘B")}</Kbd></TooltipContent></HoverTooltip>}
			{column ? null : <ConnectionStatusButton />}
			{/* When native window buttons take most of the bar, activity is still in the sidebar. */}
			{column ? null : <ActivityRow calling={s.activity()} onOpen={(id) => void s.openCalling(id)} onClearUnread={() => s.clearUnread()} availableWidth={76} align="start" className={s.tabs.length ? "@max-sm/title:hidden" : undefined} noDrag />}
			{!column && s.connecting ? <ConnectingPill /> : null}
			<TabRow items={s.ordered.map((t) => t.item)} front={s.active?.item} noDrag />
			<div className="flex shrink-0 items-center">
				{s.ordered.length > 1 ? <TabListButton items={s.ordered.map((t) => t.item)} front={s.active?.item} noDrag /> : null}
				<NewConversationButton disabled={s.loadingWorkspace} noDrag />
			</div>
			<span data-slot="drag-space" className="h-full min-w-0 flex-1" />
			<AttentionTrigger noDrag />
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

/** What a tab or a pane shows, in its group's body or alone in a narrow window. */
const Body = memo(function Body({ item }: { item: string }) {
	const s = useModel(store);
	const pane = paneOf(item);
	if (pane === "code") return s.codeTab ? <TabBoundary key={`code:${s.codeTab.id}`} what="code panel" close={() => (s.close("code"), s.touch())}><CodePanel tab={s.codeTab} /></TabBoundary> : <PaneFrame><Empty><EmptyHeader><EmptyMedia variant="icon"><CodeXmlIcon /></EmptyMedia><EmptyTitle>No conversation is open</EmptyTitle><EmptyDescription>The code panel shows the files, changes, terminal, browser and design canvas for the most recent conversation. Open a conversation to use it.</EmptyDescription></EmptyHeader></Empty></PaneFrame>;
	if (pane === "view") return <ViewAside />;
	const tab = s.tabOf(item);
	if (!tab) return <NoTab />;
	return (
		<TabBoundary key={tab.id} what={tab.kind === "chat" ? `conversation` : tab.kind} close={() => s.closeTab(tab)}>
			{tab.kind === "settings" ? <Settings /> : tab.kind === "manual" ? <Manual /> : tab.kind === "files" ? <HomeFiles /> : tab.kind === "events" ? <Events tab={tab} /> : <Conversation key={tab.id} tab={tab} />}
		</TabBoundary>
	);
});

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
function Edge({ h, next, resolve }: { h: dock.Handle | dock.CssHandle; next?: string; resolve?: () => dock.Handle | undefined }) {
	const row = h.dir === "row";
	const getHandle = () => ("length" in h ? h : resolve?.());
	// From the shares as drawn, which keep each group at its least whatever the tree says: the edge moves from where it is seen.
	const by = (px: number) => {
		const edge = getHandle();
		if (edge) store.resizeSplit(edge.split, dock.dragEdge(edge.sizes, edge.index, px, edge.length, edge.least), true);
	};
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
	const style = "length" in h
		? { left: h.rect.x, top: h.rect.y, width: h.rect.width, height: h.rect.height }
		: { left: dock.cssLength(h.rect.left), top: dock.cssLength(h.rect.top), width: dock.cssLength(h.rect.width), height: dock.cssLength(h.rect.height) };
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
			style={style}
			onPointerDown={(e) => {
				if (e.button !== 0 || drag.current) return;
				const edge = getHandle();
				if (!edge) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				drag.current = { pointer: e.pointerId, start: row ? e.clientX : e.clientY, edge, sizes: edge.sizes };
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
function DockArea({ column }: { column: boolean }) {
	const s = useModel(store);
	// Drawn again when the window crosses the width where the groups give way to one tab at a time and the panes to sheets (`store.sheets`).
	useMediaQuery(ROOM);
	const [room, setRoom] = useState<{ width: number; height: number }>();
	const roomRef = useRef<{ width: number; height: number }>(undefined);
	const roomGate = useRef<{
		cssMode: boolean;
		sheets: boolean;
		overlay: boolean;
		dragging: boolean;
		evalState: (w: number, h: number) => { isSheets: boolean; isOverlay: boolean; isUnclamped: boolean };
	}>(undefined);
	// A ref of a callback that stays the same, so that the room is observed once, from when it is there.
	// Seeding from `getBoundingClientRect` keeps `room` ready even if the window starts narrow and widens before ResizeObserver fires.
	const measure = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		const update = (width: number, height: number) => {
			const prev = roomRef.current;
			if (prev && prev.width === width && prev.height === height) return;
			roomRef.current = { width, height };
			const g = roomGate.current;
			if (!prev || !g) {
				setRoom({ width, height });
				return;
			}
			const next = g.evalState(width, height);
			const nextCss = !next.isSheets && !g.dragging && next.isUnclamped;
			// Proportional CSS layout positions single groups and unclamped splits without per-pixel React
			// commits; only re-render when clamping, sheets, or the Attention drawer threshold flips.
			if (!nextCss || !g.cssMode || next.isSheets !== g.sheets || next.isOverlay !== g.overlay) {
				setRoom({ width, height });
			}
		};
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
	const liveRoom = roomRef.current ?? room;
	const tree = s.tabs.length ? s.dock : NONE;
	const groups = dock.groupsOf(tree);
	const leftInset = column ? 0 : GAP;
	const gutter = column ? GAP : GAP * 2;
	// Leave a compact composer and readable transcript under each bar, even in a stack.
	const unit = rem();
	const compact = { row: 22 * unit, column: 18 * unit + barHeight(true) };
	const least = { row: (PANE_MIN / 16) * unit, column: compact.column };
	const needed = dock.leastOf(tree, "row", compact, GAP) + gutter;
	const neededH = dock.leastOf(tree, "column", compact, GAP) + GAP;
	const drawerWidth = Math.min(28 * unit, window.innerWidth * 0.44);
	const evalState = (w: number, h: number) => {
		const isSingle = s.sheets || (tree.kind === "split" && (w < needed || h < neededH));
		const isOverlay = isSingle || w - drawerWidth < needed;
		const drw = s.attentionOpen && !isOverlay ? drawerWidth : 0;
		const box = !isSingle ? { x: leftInset, y: 0, width: w - gutter - drw, height: h - GAP } : undefined;
		const isUnclamped = !isSingle && (tree.kind === "group" || (box !== undefined && dock.cssSupported(tree, box, GAP, least)));
		let isSheets = isSingle;
		// The last bar also needs the window commands, drag space and (for chats) the picker and Plus.
		if (!isSheets && !drw && tree.kind === "split" && box) {
			const laid = dock.layout(tree, box, GAP, least);
			isSheets = groups.some((g) => {
				const sides = laid.sides.get(g.id)!;
				if (!sides.top || !sides.right) return false;
				const talks = g.items.some((item) => !paneOf(item));
				return laid.groups.get(g.id)!.width - caption < (talks ? 18 : 15) * unit;
			});
		}
		return { isSingle, isOverlay, drw, box, isUnclamped, isSheets };
	};
	const state = liveRoom
		? evalState(liveRoom.width, liveRoom.height)
		: { isSingle: s.sheets, isOverlay: true, drw: 0, box: undefined, isUnclamped: !s.sheets && tree.kind === "group", isSheets: s.sheets };
	const { isSingle: single, isOverlay: overlay, drw: drawer, box: area, isUnclamped, isSheets: sheets } = state;
	const dragging = !single && (s.dragging !== undefined || s.tabDragIn);
	// Pure CSS positioning for single groups and unclamped splits avoids per-pixel React commits and double layout.
	const cssMode = !sheets && !dragging && isUnclamped;
	roomGate.current = { cssMode, sheets, overlay, dragging, evalState };
	const cssAt = cssMode ? dock.cssLayout(tree, { left: leftInset, right: GAP, bottom: GAP }, GAP, least) : undefined;
	const at = !sheets && !cssMode && area ? dock.layout(tree, area, GAP, least) : undefined;
	const activeDrag = !sheets && dragging;
	const resolveHandle = (split: string, index: number) => {
		const r = roomRef.current;
		if (!r) return undefined;
		const st = evalState(r.width, r.height);
		if (!st.box) return undefined;
		return dock.layout(tree, st.box, GAP, least).handles.find((item) => item.split === split && item.index === index);
	};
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
	const bodies: Array<{ key: string; item?: string; g?: dock.Group; sides?: dock.Sides; style?: React.CSSProperties }> = sheets
		? [{ key: tab?.item ?? NONE.id, item: tab?.item }]
		: cssAt
			? shown.map(({ g, item }) => {
				const r = cssAt.groups.get(g.id)!;
				const sides = cssAt.sides.get(g.id)!;
				const barRem = sides.top ? 3 : 2.25;
				return {
					key: item ?? g.id,
					item,
					g,
					sides,
					style: {
						left: dock.cssLength(r.left),
						top: dock.cssLength(r.top, barRem),
						width: dock.cssLength(r.width),
						height: dock.cssLength(r.height, -barRem),
					},
				};
			})
			: at
				? shown.map(({ g, item }) => {
					const r = bodyOf(g.id)!;
					return {
						key: item ?? g.id,
						item,
						g,
						sides: at.sides.get(g.id)!,
						style: { left: r.x, top: r.y, width: r.width, height: r.height },
					};
				})
				: [];
	const panes = sheets ? (Object.keys(PANE) as Beside[]).filter((which) => s.shown(which)) : [];
	const pane = panes.find((which) => dock.groupHolding(tree, PANE[which])?.id === s.focus) ?? panes[0];
	const content = (
		<div
			data-slot={sheets ? undefined : "dock"}
			data-dropping={activeDrag || undefined}
			className={sheets ? "flex min-h-0 min-w-0 flex-1 flex-col" : "relative min-h-0 min-w-0 flex-1"}
		>
			{sheets ? (
				<TitleBar ref={measureBar} />
			) : cssAt || at ? (
				byId.map((g) => {
					const sides = (cssAt ?? at)!.sides.get(g.id)!;
					const barStyle: React.CSSProperties = cssAt
						? (() => {
							const r = cssAt.groups.get(g.id)!;
							return { left: dock.cssLength(r.left), top: dock.cssLength(r.top), width: dock.cssLength(r.width) };
						})()
						: (() => {
							const r = at!.groups.get(g.id)!;
							return { left: r.x, top: r.y, width: r.width };
						})();
					return (
						<div key={g.id} className="absolute flex flex-col" style={barStyle}>
							<GroupBar g={g} top={sides.top} left={sides.left} right={sides.right} column={column} drawer={drawer > 0} ref={sides.top && sides.right && !drawer ? measureBar : undefined} />
						</div>
					);
				})
			) : null}
			{bodies.map((b) => (
				<div
					key={b.key}
					id={!sheets ? (b.item === PANE.code ? "code-panel" : b.item === PANE.view ? "view-panel" : undefined) : undefined}
					data-slot={sheets ? "room" : "group-body"}
					data-group={b.g?.id}
					data-index={b.g ? groups.indexOf(b.g) : undefined}
					data-edges={b.sides ? (["top", "left", "right", "bottom"] as const).filter((e) => b.sides![e]).join(" ") : undefined}
					data-focus={(b.g && s.focus === b.g.id) || undefined}
					// Clipped in dock mode: in a window too small for every group's least, a group's content is cut at its edge and never drawn over its neighbour.
					className={sheets ? cn("flex min-h-0 flex-1 pr-1.5 pb-1.5", !column && "pl-1.5") : "absolute flex overflow-hidden"}
					style={b.style}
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
					<SideSheet slot="pane-sheet" sheet title={tabLabel(PANE[pane])} onClose={() => s.close(pane)} bar={<TabRow items={panes.map((which) => PANE[which])} front={PANE[pane]} />}>
						<Body item={PANE[pane]} />
					</SideSheet>
				)
			) : cssAt || at ? (
				<>
					{(cssAt ?? at)!.handles.map((h) => {
						const after = dock.findNode(tree, h.split);
						const panes = after?.kind === "split" ? dock.itemsOf(after.children[h.index + 1]).map(paneOf).filter(Boolean).join(" ") : "";
						return <Edge key={`${h.split}:${h.index}`} h={h} next={panes || undefined} resolve={cssAt ? () => resolveHandle(h.split, h.index) : undefined} />;
					})}
					{activeDrag && at ? byId.map((g) => <DropZones key={g.id} group={g.id} rect={bodyOf(g.id)!} sides={at.sides.get(g.id)!} area={area!} />) : null}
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
	const { isMobile, setOpenMobile, toggleSidebar } = useSidebar();
	// The menu's Toggle Sidebar goes to the stock toggle, which knows whether the side bar is a column or a sheet.
	useSignal("sidebar", toggleSidebar);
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
			<DialogContent showCloseButton={false} className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Keys and commands</DialogTitle>
				</DialogHeader>
				<ScrollArea className="-mx-4 max-h-[50vh] min-w-0 wrap-break-word flex min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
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
				<DialogFooter>
					<Button variant="outline" onClick={close}>Close</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The foot of the side bar for a newer app (`Store.updatePhase`): the wait and its call-off, Restart to update, the download, or the release's page. */
function UpdateButton({ update: u }: { update: UpdatePhase }) {
	const s = useModel(store);
	switch (u.phase) {
		case "waiting":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton data-update={u.phase} data-version={u.version} onClick={() => s.cancelUpdateWait()} />}><HourglassIcon /><span className="min-w-0 flex-1 truncate">Restarts when the work is done</span><XIcon /></TooltipTrigger><TooltipContent>{`Pine ${u.version} will be installed once no conversation is working. Click to cancel the wait. The update stays ready for the next restart or quit.`}</TooltipContent></HoverTooltip>;
		case "ready":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton variant="outline" data-update={u.phase} data-version={u.version} onClick={() => void s.restartToUpdate()} />}><RotateCwIcon /><span className="min-w-0 flex-1 truncate">Restart to update</span></TooltipTrigger><TooltipContent>{`Pine ${u.version} is downloaded. Pine will quit, replace this app (${u.mine}) with the new one and reopen, along with the pine it started.`}</TooltipContent></HoverTooltip>;
		case "downloading":
			return <SidebarMenuButton disabled data-update={u.phase} data-version={u.version}><DownloadIcon /><span className="min-w-0 flex-1 truncate">Downloading Pine {u.version}…</span></SidebarMenuButton>;
		case "link":
			return <HoverTooltip><TooltipTrigger render={<SidebarMenuButton variant="outline" data-update={u.phase} data-version={u.version} onClick={() => void bridge.open(u.url)} />}><ArrowUpIcon /><span className="min-w-0 flex-1 truncate">Pine {u.version} is available</span><ExternalLinkIcon /></TooltipTrigger><TooltipContent>{`${u.reason ? `${u.reason} ` : ""}This is Pine ${u.mine}. Click to open the release page on GitHub in your browser. The new app is ${newApp().what} there: ${newApp().how}.`}</TooltipContent></HoverTooltip>;
	}
}

/**
 * After "Check for Updates…" found a newer app: ready to install with a restart, waiting for the
 * work to end before it restarts (the wait can be called off there), being downloaded, or
 * where it is when the app does not update itself (the setting off, a checkout, a download that failed).
 */
function UpdateAsk() {
	const s = useModel(store);
	const u = s.updatePhase;
	const close = () => ((s.updateAsk = false), s.touch());
	if (!u) return null;
	const title = { link: `Pine ${u.version} is available`, waiting: `Pine ${u.version} is ready`, ready: `Pine ${u.version} is ready`, downloading: `Downloading Pine ${u.version}` }[u.phase];
	const text = {
		link: `This is Pine ${u.mine}. The new app is ${newApp().what} on the release page on GitHub: ${newApp().how}.`,
		waiting: `This is Pine ${u.mine}. Pine will restart to update once no conversation is working. Cancel the wait to keep working on this version. The update stays ready for the next restart or quit.`,
		ready: `This is Pine ${u.mine}. When you restart to update, Pine quits, replaces this app with the new one and reopens, along with the pine it started. You can also quit whenever you like, and the update is installed then.`,
		downloading: `This is Pine ${u.mine}. The new app is downloading in the background. "Restart to update" appears at the bottom of the sidebar when it is ready.`,
	}[u.phase];
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere sm:max-w-lg" data-dialog="update" data-update={u.phase} data-version={u.version}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					{u.phase === "link" && u.reason ? <DialogDescription className="select-text">{u.reason}</DialogDescription> : null}
					<DialogDescription className="select-text">{text} Your pine home, with your agents, conversations and settings, stays as it is.</DialogDescription>
				</DialogHeader>
				{u.phase === "link" ? <p className="cursor-auto font-mono text-xs text-muted-foreground select-text">{u.url}</p> : null}
				<DialogFooter>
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
			<DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere sm:max-w-lg" data-slot="home-screen-tip">
				<DialogHeader>
					<DialogTitle>Add Pine to your home screen</DialogTitle>
					<DialogDescription className="select-text">In your browser's menu, choose Add to Home screen. Pine then opens like an app and connects to {s.service.host ? s.nameOf(s.service.host) : "your computer"} automatically. It keeps this browser's key, so you do not have to pair again.</DialogDescription>
				</DialogHeader>
				<DialogFooter>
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
			<DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto wrap-anywhere sm:max-w-xl" data-dialog="notice" data-notice={notice.id} data-kind={notice.kind}>
				<DialogHeader className="shrink-0">
					<DialogTitle>{notice.title}</DialogTitle>
					<DialogDescription className="select-text">{notice.text}</DialogDescription>
				</DialogHeader>
				{busy && s.initLines.length ? <Printed sm className="min-h-16" text={s.initLines.slice(-12).join("\n")} /> : null}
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

const clampSideWidth = (px: number, limit = SIDE_MAX) => Math.min(limit, Math.max(SIDE_MIN, Math.round(px)));

/**
 * Sidebar column + drag handle beside the dock. Mutates `#sidebar-panel`'s width directly via pointer capture (like
 * `Edge` between dock groups) instead of `react-resizable-panels`, which injects a universal `*, *:hover` cursor
 * stylesheet on pointer transitions and triggers a full-DOM style recalc across long transcripts.
 */
function SidebarSplit({ column, children }: { column: boolean; children: ReactNode }) {
	const stored = store.widthOf("sidebar");
	const [width, setWidth] = useState(() => clampSideWidth(stored ?? (Number(localStorage.getItem(SIDE_KEY)) || SIDE_WIDTH)));
	const groupRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const drag = useRef<{ pointer: number; startX: number; startWidth: number; limit: number; width: number; frame?: number }>(undefined);

	useEffect(() => {
		if (stored !== undefined && !drag.current) setWidth(clampSideWidth(stored));
	}, [stored]);

	useEffect(() => () => {
		if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
	}, []);

	const maxAllowed = () => {
		const groupWidth = groupRef.current?.getBoundingClientRect().width;
		return groupWidth ? Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.floor(groupWidth - MAIN_MIN - 1))) : SIDE_MAX;
	};

	const commit = (px: number) => {
		const next = clampSideWidth(px, maxAllowed());
		setWidth(next);
		if (panelRef.current) panelRef.current.style.width = `${next}px`;
		store.setPanelWidth("sidebar", next);
		if (typeof bridge.windowLayout !== "function") localStorage.setItem(SIDE_KEY, String(next));
	};

	const resize = (e: React.PointerEvent<HTMLDivElement>) => {
		const held = drag.current;
		if (!held || held.pointer !== e.pointerId) return;
		const edge = e.currentTarget;
		if (e.type === "pointermove" || e.type === "pointerup") {
			const next = clampSideWidth(held.startWidth + e.clientX - held.startX, held.limit);
			if (next !== held.width) {
				held.width = next;
				if (e.type === "pointermove" && held.frame === undefined) {
					held.frame = requestAnimationFrame(() => {
						held.frame = undefined;
						if (panelRef.current) panelRef.current.style.width = `${held.width}px`;
						edge.setAttribute("aria-valuenow", String(held.width));
					});
				}
			}
		}
		if (e.type !== "pointermove") {
			if (held.frame !== undefined) cancelAnimationFrame(held.frame);
			drag.current = undefined;
			delete edge.dataset.dragging;
			commit(held.width);
		}
	};

	return (
		<div ref={groupRef} className="flex h-full w-full min-w-0">
			{column ? (
				<>
					<div
						id="sidebar-panel"
						ref={panelRef}
						className="flex shrink-0"
						style={{ width, maxWidth: `max(${SIDE_MIN}px, calc(100% - ${MAIN_MIN}px - 1px))` }}
					>
						<Sidebar />
					</div>
					<div
						data-slot="sidebar-edge"
						role="separator"
						tabIndex={0}
						aria-orientation="vertical"
						aria-label="Resize sidebar"
						aria-valuemin={SIDE_MIN}
						aria-valuemax={SIDE_MAX}
						aria-valuenow={width}
						title="Drag to resize the sidebar"
						className="relative z-10 flex w-px shrink-0 cursor-col-resize touch-none items-center justify-center bg-transparent ring-offset-background before:absolute before:inset-y-2 before:right-0 before:w-0.5 before:rounded-full before:transition-colors after:absolute after:inset-y-0 after:left-1/2 after:w-2.5 after:-translate-x-1/2 hover:before:bg-ring/50 active:before:bg-ring data-[dragging=true]:before:bg-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
						onPointerDown={(e) => {
							if (e.button !== 0 || drag.current || !panelRef.current) return;
							e.preventDefault();
							e.currentTarget.setPointerCapture(e.pointerId);
							const startWidth = Math.round(panelRef.current.getBoundingClientRect().width);
							drag.current = { pointer: e.pointerId, startX: e.clientX, startWidth, limit: maxAllowed(), width: startWidth };
							e.currentTarget.dataset.dragging = "true";
						}}
						onPointerMove={resize}
						onPointerUp={resize}
						onPointerCancel={resize}
						onLostPointerCapture={resize}
						onDoubleClick={() => commit(SIDE_WIDTH)}
						onKeyDown={(e) => {
							const step = e.shiftKey ? 100 : 20;
							if (e.key === "ArrowLeft") {
								e.preventDefault();
								commit(width - step);
							} else if (e.key === "ArrowRight") {
								e.preventDefault();
								commit(width + step);
							} else if (e.key === "Home") {
								e.preventDefault();
								commit(SIDE_MIN);
							} else if (e.key === "End") {
								e.preventDefault();
								commit(SIDE_MAX);
							}
						}}
					/>
				</>
			) : null}
			<div id="main" className="flex min-w-0 flex-1">
				{children}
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
	const s = useModel(store);
	const [help, setHelp] = useState(false);
	useEffect(() => void s.boot(), [s]);
	useSignal("help", () => setHelp(true));
	// Browser / preview shortcuts mirroring the Electron menu accelerators, plus mouse side buttons.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.defaultPrevented) return;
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
	// A file dropped beside the input must not take the window to that file.
	useEffect(() => {
		const stop = (e: DragEvent) => e.preventDefault();
		window.addEventListener("dragover", stop);
		window.addEventListener("drop", stop);
		return () => (window.removeEventListener("dragover", stop), window.removeEventListener("drop", stop));
	}, []);
	const ready = (s.service.status === "ready" || s.reconnectingInPlace) && s.agents.length > 0 && s.opened;
	const showWorkspace = ready || s.connecting;
	const tab = s.active;
	const tabLabel = !ready || !tab ? undefined : tab.kind === "events" ? "Events" : tab.kind === "settings" ? "Settings" : tab.kind === "manual" ? "Manual" : tab.kind === "files" ? "Files" : tab.kind === "task" ? `${tab.agent} #${tab.task}` : tab.kind === "peer-chat" ? `${tab.agent} · ${s.titleOf(tab.agent, tab.session)}` : !s.hasTitle(tab.agent, tab.session) ? tab.agent : `${tab.agent} · ${s.titleKnown(tab.agent, tab.session) ? s.titleOf(tab.agent, tab.session) : tab.session}`;
	const envLabel = s.remote ?? (isLocalHome(s.service.host) ? (s.service.status === "ready" ? s.service.label : s.nameOf(s.service.host!)) : undefined);
	const windowTitle = [tabLabel, envLabel, "Pine"].filter(Boolean).join(" — ");
	useEffect(() => {
		document.title = windowTitle;
	}, [windowTitle]);
	// Narrower than stock's breakpoint (Tailwind's `md`), the side bar lies over the page instead of beside it, as stock's
	// own sheet. (The panel beside a conversation does the same below `lg`: CodePanel.tsx.)
	const narrow = useIsMobile();
	const column = s.sidebar && !narrow;
	// The window itself: one continuous surface behind the sidebar, top tab bar, and panel gutters.
	// When a backdrop material is active it uses --sidebar (frosted glass); otherwise solid --muted.
	return (
		<div className={cn("flex h-full text-sm", s.translucent ? "bg-sidebar" : "bg-muted")}>
			{!showWorkspace ? (
				<Gate />
			) : (
				// The stock provider follows the model: its own ⌘B, where the page gets the key before the menu, toggles the same
				// setting in a wide window, and its sheet in a narrow one. Its height is the window's (h-full), not the stock
				// min-h-svh: on a phone the page ends above the home indicator and the keyboard, short of the screen.
				<SidebarProvider className="min-h-0" open={s.sidebar} onOpenChange={(open) => s.showSidebar(open)}>
					{narrow ? <Sidebar /> : null}
					<SidebarSplit column={column}>
						<SidebarSignals />
						<DockArea column={column} />
					</SidebarSplit>
				</SidebarProvider>
			)}
			{s.notice ? <StartNotice key={s.notice.id} notice={s.notice} /> : null}
			{s.updateAsk ? <UpdateAsk /> : null}
			{s.homeScreen ? <HomeScreenTip /> : null}
			{s.pairAsk ? <PairConfirm key={s.pairAsk.link} link={s.pairAsk} device={s.device} onPair={() => void s.confirmPair()} onCancel={() => s.dropPair()} /> : null}
			{ready && s.pendingShare ? <ShareTargetHost /> : null}
			{s.picker ? <PickDialog key={s.picker.title} p={s.picker} /> : null}
			{s.publishing ? <PublishDialog /> : null}
			{/* A new agent is met in its conversation: once made, that opens in a tab, wherever the dialog was opened from. */}
			<ThingDialog />
			{s.newAgent ? <NewAgent close={() => ((s.newAgent = false), s.touch())} made={(id) => ((s.newAgent = false), s.touch(), void s.openTab(id, "main"))} /> : null}
			{s.palette ? <Palette /> : null}
			<ConversationPreviewHoverHost />
			{help ? <Help close={() => setHelp(false)} /> : null}
		</div>
	);
}
