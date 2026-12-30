// The view: a panel at the right of the window that draws all of pine at a glance, beside the side
// panel and the browser. What it draws is the owner's choice: a view, a script in <home>/views
// (src/views.ts, docs/references/views.md), named by `ui.view`. The panel runs it in a sandboxed frame
// (view.html, view-frame.ts) and tells it the shape of pine and nothing of its content (view-state.ts);
// the view tells the panel what to show or open. Around it the panel keeps what is the owner's to see
// in full: what asks them, on top, and below the view what happened and what is chosen, in words.
// Without a view (none in the folder, or `ui.view` "off") the app shows no button for the panel.
import { BotIcon, ChevronRightIcon, CircleCheckIcon, CircleXIcon, ClipboardListIcon, ClockIcon, CopyIcon, ExternalLinkIcon, HourglassIcon, LayoutGridIcon, PanelsTopLeftIcon, PenLineIcon, RadioIcon, ShieldIcon, ShieldOffIcon, SparklesIcon, TriangleAlertIcon, UserIcon, WebhookIcon, WrenchIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { type Layout, usePanelRef } from "react-resizable-panels";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { lookOf } from "@/components/agent-face";
import { bloubShapeOf } from "@/components/agent-bloub";
import { viewPath } from "@/components/bloub-shapes";
import { AgentAvatar } from "@/components/agent-avatar";
import { FACES, faceOf } from "@/components/agent-face";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Pulse } from "@/components/pulse";
import { SHEET_CLOSE, SideSheet } from "@/components/side-sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ViewFace, ViewHappening, ViewTarget } from "../../src/view-kit.ts";
import { AgentsView } from "./AgentsView.tsx";
import { api } from "./api.ts";
import { boardLabel, taskLine, TaskProgress } from "./Board.tsx";
import { TranscriptEntries } from "./Conversation.tsx";
import { SessionsView } from "./SessionsView.tsx";
import { useLoad } from "./use-load.ts";
import { store, useModel } from "./model.ts";
import { AGENT_COLORS } from "./theme.ts";
import { type Holdings, happeningsOf, knownTarget, talkHappenings, viewStateOf } from "./view-state.ts";
import { colorFor, ENDED, type From, fromText, type Job, World } from "./view-world.ts";
import { count } from "./text.ts";
import { agentName } from "./agent-names.ts";


const NARROW_TO_WIDE = ["manual", "plan", "safe", "auto", "bypass"];
/** Whether mode `a` is stricter than `b`. */
const stricter = (a: string, b: string) => NARROW_TO_WIDE.indexOf(a) >= 0 && NARROW_TO_WIDE.indexOf(a) < NARROW_TO_WIDE.indexOf(b);

/** What is chosen: an agent, or a piece of work. */
type Sel = { k: "agent"; id: string } | { k: "job"; id: number } | { k: "board"; id: number; task?: number } | undefined;

// ---- the world, fed from the start --------------------------------------------------------------------------------

/** The one world of this window. It takes every batch of events, also while the view is closed, so that it opens on the recent past. */
export const world = new World();
/** What an agent has, by name only: fetched with the agents (`holdings`), for the view. */
export const holdings = new Map<string, Holdings>();
/** Who hears what just happened: the frame of the view, while it is open. */
const happenings = new Set<(h: ViewHappening) => void>();
const announce = (list: ViewHappening[]) => {
	for (const h of list) for (const fn of happenings) fn(h);
};
/** What the events do not say and the view shows: asked again when an event says it may have changed. */
const stale = { conversations: true, schedules: true, boards: true, holdings: true };
/** The tools that change what an agent has (sources, subscriptions, MCP servers, skills, schedules) or which agents there are. */
const SETUP = /^((add|remove)_(source|source_type|mcp_server|skill|schedule)|subscribe|unsubscribe|(create|remove|rename|update)_agent)$/;
/** Asks each agent what it has, and the daemon which sources there are, and gives both to the world. */
async function fetchHoldings(agents: string[], gone: () => boolean): Promise<void> {
	const [sources] = await Promise.all([
		api.sources().catch(() => undefined),
		...agents.map(async (id) => {
			const d = await api.agentDetail(id).catch(() => undefined);
			const h = d?.holdings;
			if (!gone() && h && world.places.has(id)) holdings.set(id, { servers: [...h.servers], skills: [...h.skills], sources: [...h.sources], schedules: [...h.schedules] });
		}),
	]);
	if (gone()) return;
	if (sources) world.setSources(sources);
	else world.touch();
}
store.taps.add((batch) => {
	world.take(batch);
	for (const e of batch) {
		const p = e.payload as { tool?: unknown; phase?: unknown } | undefined;
		if (/^agent\/[^/]+\/tool$/.test(e.topic) && p?.phase === "end" && SETUP.test(String(p.tool ?? ""))) stale.holdings = true;
		// A conversation was made, removed, branched or given a worktree; work began or ended in one (a branch is new with its first work).
		if (e.topic === "pine/conversation" || /^agent\/[^/]+\/(started|done|failed)$/.test(e.topic)) stale.conversations = true;
		if (e.topic === "pine/board") stale.boards = true;
		if (e.source === "timer" || e.topic === "pine/settings" || /^agent\/[^/]+\/tool$/.test(e.topic)) stale.schedules ||= e.source === "timer" || e.topic === "pine/settings" || /schedule/.test(String((e.payload as { tool?: unknown })?.tool ?? ""));
	}
	if (!happenings.size) return;
	announce(happeningsOf(batch, world, holdings));
});

const PALETTE = AGENT_COLORS.map((c) => c.hex);
const colorOf = (agent: string) => colorFor(world.places.get(agent), PALETTE);
/** The shape a view draws an agent in: its avatar's, and none where the avatar shows initials. */
const viewFaceOf = (id: string): ViewFace | undefined => {
	const a = store.agent(id);
	return a?.initials && !a.shape ? undefined : viewPath(bloubShapeOf(id, a?.main, a?.shape));
};

/**
 * The world, drawn again as it changes, but four times a second at most: while agents write, the daemon
 * sends many events a second, and the panel's words need not follow each one.
 */
let seen = 0;
let at = 0;
let later: number | undefined;
const calm = new Set<() => void>();
world.subscribe(() => {
	if (!calm.size) {
		seen = world.v;
		return;
	}
	if (later !== undefined) return;
	later = window.setTimeout(() => {
		later = undefined;
		at = Date.now();
		seen = world.v;
		for (const fn of calm) fn();
	}, Math.max(0, 250 - (Date.now() - at)));
});
const subscribeCalm = (fn: () => void) => (calm.add(fn), () => void calm.delete(fn));

function useWorld(): World {
	useSyncExternalStore(subscribeCalm, () => seen);
	return world;
}

/** Draws again every `ms` while mounted: for times that count up. */
function useNow(ms: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), ms);
		return () => window.clearInterval(id);
	}, [ms]);
	return now;
}

let seededFor: string | undefined;
/** The pine whose recent past the world holds: until it is `seededFor`, the feed is loading, not empty. */
let seededDone: string | undefined;
/** Whether the world has been seeded for the pine it shows. */
export const isSeeded = () => seededDone !== undefined && seededDone === seededFor;

/** Fetches what the events do not repeat: recent tasks, open conversations, sources, open questions. The rooms again every few seconds. */
function useSeed(): void {
	const s = useModel(store);
	useEffect(() => {
		world.setPlaces(s.agents.map((a) => ({ id: a.id, main: a.main, color: a.color, mode: a.mode, description: a.description })));
		for (const id of holdings.keys()) if (!world.places.has(id)) holdings.delete(id);
		stale.holdings = stale.conversations = true;
	}, [s.agents]);
	useEffect(() => {
		let gone = false;
		// Another pine (Settings > Environments): what the world knew was about the one before.
		const which = `${s.service.host ?? ""}\0${s.home ?? ""}`;
		if (seededFor !== undefined && seededFor !== which) {
			seededDone = undefined;
			holdings.clear();
			world.reset();
		}
		seededFor = which;
		// A slow reply shouldn't let the next poll start a second copy of the same request.
		const pending = new Set<() => Promise<void>>();
		const poll = (load: () => Promise<void>) => {
			if (pending.has(load)) return;
			pending.add(load);
			void load().finally(() => pending.delete(load));
		};
		void (async () => {
			const [tasks, asks] = await Promise.all([api.tasks(undefined, 300).catch(() => []), api.approvals().catch(() => [])]);
			if (gone) return;
			world.seed(tasks as any);
			world.setAsks(asks);
			seededDone = which;
			world.touch();
		})();
		// The mode each conversation works in and whether it read outside content come from the daemon's status, which
		// no event repeats: asked as soon as new work starts, often while work runs, now and then while all is quiet.
		let asked = 0;
		let known = "";
		const rooms = async () => {
			const at = (asked = Date.now());
			const st = await api.status().catch(() => undefined);
			if (gone || !st) return;
			const read = world.setRooms(st.sessions.map((r) => ({ agent: r.agent, session: r.session, busy: r.busy, outside: r.tainted, mode: r.mode, trust: r.trust })));
			// Work whose end went unheard (the daemon was restarted, the stream was down for a moment) is not at work for
			// ever: what the daemon no longer runs is ended here as its record of it says.
			for (const id of world.unheard(st.running.map((r) => r.task), at))
				void api.taskRecord(id).then(
					(t) => !gone && world.settle(id, t),
					() => !gone && world.settle(id),
				);
			announce(read.map((r) => ({ k: "outside" as const, agent: r.agent, ...(world.talks.has(`${r.agent}:${r.session}`) ? { conversation: world.talkId(r.agent, r.session) } : {}) })));
		};
		poll(rooms);
		// Each agent's conversations (which is a branch of which, which works in a worktree) and the schedules with
		// their next time: asked when an event says they may have changed, and now and then.
		let talked = 0;
		let timed = 0;
		let boarded = 0;
		// What each agent has and which sources there are: asked when an agent's setup tool ended, and now and then for what the owner changed in Settings.
		let held = 0;
		const holds = () => {
			held = Date.now();
			stale.holdings = false;
			return fetchHoldings([...world.places.keys()], () => gone);
		};
		poll(holds);
		// The boards (how many tasks stand how, and which work has one): asked when pine says one changed, and now and then.
		const boards = async () => {
			boarded = Date.now();
			stale.boards = false;
			const list = await api.allBoards().catch(() => undefined);
			if (!gone && list) world.setBoards(list);
		};
		const conversations = async () => {
			talked = Date.now();
			stale.conversations = false;
			await Promise.all(
				[...world.places.keys()].map(async (agent) => {
					const list = await api.sessions(agent).catch(() => undefined);
					if (!gone && list && world.places.has(agent)) announce(talkHappenings(world.setConversations(agent, list)));
				}),
			);
		};
		const schedules = async () => {
			timed = Date.now();
			stale.schedules = false;
			const list = await api.schedules().catch(() => undefined);
			if (!gone && list) world.setSchedules(list);
		};
		const id = window.setInterval(() => {
			const working = world.working();
			const now = working.map((j) => j.id).join(",");
			const fresh = now !== known;
			known = now;
			const t = Date.now();
			if (fresh || (working.length && t - asked > 1500) || t - asked > 8000) poll(rooms);
			if (world.places.size && ((stale.conversations && t - talked > 700) || t - talked > 20_000)) poll(conversations);
			// A schedule whose time has passed is asked about again: its next time is another.
			const due = world.schedules.some((s) => s.next !== undefined && s.next - world.skew < t - 1500);
			if ((stale.schedules && t - timed > 700) || (due && t - timed > 3000) || t - timed > 30_000) poll(schedules);
			if ((stale.boards && t - boarded > 500) || t - boarded > 30_000) poll(boards);
			if ((stale.holdings && t - held > 500) || t - held > 30_000) poll(holds);
		}, 300);
		return () => ((gone = true), window.clearInterval(id));
	}, [s.home, s.service.host]);
}

// ---- small parts all lenses use --------------------------------------------------------------------------------------

const ago = (ms: number) => (ms < 1000 ? "now" : ms < 60_000 ? `${Math.floor(ms / 1000)}s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

function FromIcon({ from, className }: { from: From; className?: string }) {
	const c = cn("size-3.5 flex-none text-muted-foreground", className);
	switch (from.k) {
		case "you":
			return <UserIcon className={c} />;
		case "clock":
			return <ClockIcon className={c} />;
		case "source":
			return <RadioIcon className={c} />;
		case "outside":
			return <WebhookIcon className={c} />;
		case "agent":
			return <span aria-hidden className={cn("inline-block size-2.5 flex-none rounded-full", className)} style={{ background: colorOf(from.id) }} />;
		case "copy":
			return <CopyIcon className={c} />;
		case "pine":
			return <SparklesIcon className={c} />;
	}
}

/** What a piece of work is doing, in a few words. */
function doingText(j: Job, w: World): string {
	switch (j.doing) {
		case "thinking":
			return "thinking";
		case "writing":
			return "writing";
		case "tool":
			return j.tool ? j.tool.replace(/^mcp__/, "").replace(/__/g, " ") : "a tool";
		case "waiting": {
			const on = j.waitingOn.map((c) => w.jobs.get(c)).filter((c): c is Job => Boolean(c && !ENDED.includes(c.doing)));
			const names = [...new Set(on.map((c) => (c.kind === "subagent" ? "copies" : c.agent)))];
			return names.length ? `waiting for ${names.join(", ")}` : "waiting";
		}
		case "asking":
			return "asks you";
		case "done":
			return "done";
		case "failed":
			return "failed";
		case "cancelled":
			return "stopped";
	}
}

function DoingIcon({ j }: { j: Job }) {
	const c = "size-3 flex-none";
	if (j.doing === "asking") return <Pulse label="asks you" className="size-1.5 bg-warn" />;
	if (j.doing === "tool") return <WrenchIcon className={c} />;
	if (j.doing === "writing") return <PenLineIcon className={c} />;
	if (j.doing === "waiting") return <HourglassIcon className={c} />;
	if (j.doing === "done") return <CircleCheckIcon className={c} />;
	if (j.doing === "failed") return <CircleXIcon className={cn(c, "text-destructive")} />;
	return <Pulse label={doingText(j, world)} className="size-1.5" />;
}

/** The marks that say how safe a piece of work is: read outside content, held to a stricter mode. */
function Marks({ j }: { j: Job }) {
	const outside = world.outside(j);
	const mode = world.modeOf(j);
	const own = world.places.get(j.agent)?.mode;
	const held = mode && own && mode !== own && stricter(mode, own);
	return (
		<>
			{held ? (
				<HoverTooltip>
					<TooltipTrigger render={<span className="flex-none text-warn" />}>
						<ShieldIcon className="size-3 shrink-0" aria-label={`limited to ${mode} mode`} />
					</TooltipTrigger>
					<TooltipContent>Limited to {mode} mode because the task was delegated from work in that mode. By default, {agentName(j.agent)} works in {own}</TooltipContent>
				</HoverTooltip>
			) : null}
			{outside ? (
				<HoverTooltip>
					<TooltipTrigger render={<span className="flex-none text-warn" />}>
						<TriangleAlertIcon className="size-3 shrink-0" aria-label="read outside content" />
					</TooltipTrigger>
					<TooltipContent>The conversation read outside content ({outside}), so the agent asks before sending anything out</TooltipContent>
				</HoverTooltip>
			) : null}
		</>
	);
}

function ModeBadge({ mode }: { mode: string }) {
	const open = mode === "auto" || mode === "bypass";
	return (
		<HoverTooltip>
			<TooltipTrigger render={<Badge variant={mode === "bypass" ? "destructive" : "secondary"} />}>
				{open ? <ShieldOffIcon data-icon="inline-start" /> : <ShieldIcon data-icon="inline-start" />}
				{mode}
			</TooltipTrigger>
			<TooltipContent>{open ? "Works with your account, without a sandbox" : mode === "plan" ? "Plan mode: read-only" : "Works in a sandbox"}{mode === "bypass" ? ", and never asks" : mode === "manual" ? ", and asks before each action" : ""}</TooltipContent>
		</HoverTooltip>
	);
}

/** Opens a piece of work where it can be read: its conversation, or the task by itself. */
function openJob(j: Job): void {
	if (j.depth === 0 && !j.session.startsWith("_t") && !j.session.endsWith("~u")) void store.openTab(j.agent, j.session, true, true, undefined, false, true);
	else void store.openTask(j.id, true);
}

// ---- the panel ---------------------------------------------------------------------------------------------------------

export function ViewAside() {
	const s = useModel(store);
	const id = s.view ?? "";
	return (
		<SideSheet
			slot="view-aside"
			title="Views"
			sheet={false}
			barClassName="pl-3 text-sm font-medium"
			onClose={() => store.close("view")}
			bar={
				<>
					{id === "overview" ? <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" /> : id === "agents" ? <BotIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <PanelsTopLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />}
					{s.views.length > 1 ? <ViewSelect id={id} /> : <span className="truncate font-medium">{id}</span>}
					<span className="min-w-0 flex-1" />
				</>
			}
		>
			<ViewPanel key={`${s.service.host ?? ""}\0${s.home ?? ""}`} id={id} />
		</SideSheet>
	);
}

/**
 * Which view the panel shows, picked where its name stands: the views in the views folder of pine's home,
 * read again each time the list opens, so that a file just put there is offered. A file pine cannot
 * hand on is listed, greyed, with what is wrong with it. The choice is pine's setting `ui.view`.
 * There is no "off" here: with no view the panel and its button are gone, and with them this list.
 */
function ViewSelect({ id }: { id: string }) {
	const s = useModel(store);
	const items = s.views.map((v) => ({ value: v.id, label: v.id }));
	const builtIn = s.views.filter((v) => v.native || v.id === "overview" || v.id === "agents");
	const custom = s.views.filter((v) => !v.native && v.id !== "overview" && v.id !== "agents");
	const renderItem = (v: (typeof s.views)[number], isBuiltIn: boolean) => (
		<SelectItem key={v.id} value={v.id} disabled={Boolean(v.problem)} title={v.problem}>
			<span className="flex min-w-0 items-start gap-2 wrap-anywhere whitespace-normal">
				{isBuiltIn ? (
					v.id === "overview" ? (
						<LayoutGridIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
					) : (
						<BotIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
					)
				) : (
					<PanelsTopLeftIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
				)}
				<span className="flex min-w-0 flex-col gap-0.5">
					<span>{v.id}</span>
					{v.problem ? <span className="text-xs">{v.problem}</span> : null}
				</span>
			</span>
		</SelectItem>
	);
	return (
		<Select items={items} value={id} onValueChange={(v) => v && v !== id && void s.setView(String(v))} onOpenChange={(open) => open && void s.refreshViews()}>
			<SelectTrigger size="sm" aria-label="Which view" data-slot="view-select" className="min-w-0">
				<SelectValue><span className="truncate">{id}</span></SelectValue>
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} align="start" className="w-max max-w-[min(24rem,var(--available-width))] min-w-56">
				{builtIn.length ? (
					<SelectGroup>
						<SelectLabel>Pine</SelectLabel>
						{builtIn.map((v) => renderItem(v, true))}
					</SelectGroup>
				) : null}
				{builtIn.length && custom.length ? <SelectSeparator /> : null}
				{custom.length ? (
					<SelectGroup>
						<SelectLabel>Custom</SelectLabel>
						{custom.map((v) => renderItem(v, false))}
					</SelectGroup>
				) : null}
			</SelectContent>
		</Select>
	);
}

/** How tall what happened is, in pixels, until the owner drags the line above it: remembered in this browser alone. */
const INSPECTOR_KEY = "pine.view.inspector";
const INSPECTOR_HEIGHT = 208;
const kept = () => {
	try {
		const px = Number(localStorage.getItem(INSPECTOR_KEY));
		return px >= 96 ? px : undefined;
	} catch {
		return undefined;
	}
};
const keep = (px: number) => {
	try {
		localStorage.setItem(INSPECTOR_KEY, String(Math.round(px)));
	} catch {
		// Storage can be closed (a private window): the line then starts where it always does.
	}
};
/** Keeps what the owner dragged to. The layout is told in shares of the room both panels have, before they are drawn anew. */
const keepHeight = (layout: Layout) => {
	const panel = document.getElementById("view-inspector-panel");
	const share = layout["view-inspector-panel"];
	if (!panel?.parentElement || share === undefined) return;
	const room = [...panel.parentElement.children].filter((el) => el.hasAttribute("data-panel")).reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
	keep((share * room) / 100);
};

export function ViewPanel({ id }: { id: string }) {
	useSeed();
	const s = useModel(store);
	const w = useWorld();
	const [sel, setSel] = useState<Sel>();
	// What was chosen and is gone (an agent removed, work forgotten) is no longer chosen.
	const gone = sel && (sel.k === "agent" ? !w.places.has(sel.id) : sel.k === "job" ? !w.jobs.has(sel.id) : !w.boards.some((b) => b.id === sel.id));
	const chosen = gone ? undefined : sel;
	const inspector = usePanelRef();
	const pick = (next: Sel) => setSel((was) => (was && next && was.k === next.k && was.id === next.id && (was.k !== "board" || next.k !== "board" || was.task === next.task) ? undefined : next));
	return (
		<div data-slot="view" data-view={id} className="flex min-h-0 flex-1 flex-col text-sm">
			<NeedsYou pick={pick} />
			{/* While the line is dragged, the view's frame lets the pointer through: a frame keeps every move over it to itself, and the drag would stop at its edge. */}
			<ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1 [&:has([data-separator=active])_iframe]:pointer-events-none" onLayoutChanged={(layout, meta) => meta.isUserInteraction && keepHeight(layout)}>
				<ResizablePanel id="view-stage" className="relative" minSize={120}>
					{id === "overview" ? (
						<SessionsView
							world={w}
							worldVersion={w.v}
							seeded={isSeeded()}
							colorOf={colorOf}
							selectedJobId={chosen?.k === "job" ? chosen.id : undefined}
							onSelectJob={(jobId) => setSel({ k: "job", id: jobId })}
							onSelectAgent={(agent) => setSel({ k: "agent", id: agent })}
						/>
					) : id === "agents" ? (
						<AgentsView
							world={w}
							worldVersion={w.v}
							seeded={isSeeded()}
							colorOf={colorOf}
							holdings={holdings}
							selectedAgentId={chosen?.k === "agent" ? chosen.id : undefined}
							selectedJobId={chosen?.k === "job" ? chosen.id : undefined}
							selectedBoard={chosen?.k === "board" ? { id: chosen.id, task: chosen.task } : undefined}
							onSelectAgent={(agent) => setSel({ k: "agent", id: agent })}
							onSelectJob={(jobId) => setSel({ k: "job", id: jobId })}
							onSelectBoard={(boardId, task) => setSel({ k: "board", id: boardId, task })}
						/>
					) : s.viewsHere ? (
						<ViewFrame key={id} id={id} sel={chosen} pick={(t) => setSel(t)} />
					) : null}
				</ResizablePanel>
				<ResizableHandle disableDoubleClick onDoubleClick={() => (inspector.current?.resize(INSPECTOR_HEIGHT), keep(INSPECTOR_HEIGHT))} title="Drag to resize the view and the activity list" />
				<ResizablePanel id="view-inspector-panel" panelRef={inspector} defaultSize={kept() ?? INSPECTOR_HEIGHT} minSize={96} groupResizeBehavior="preserve-pixel-size">
					<Inspector sel={chosen} pick={pick} />
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}

/**
 * The frame the view runs in. It is sandboxed with scripts and nothing else: an origin of its own, no
 * bridge, no storage of the page's, and a policy of its own that lets it reach no address (view.html).
 * It is handed the view's code once and pine's state as it changes, and asks the panel to show or
 * open something, which the panel checks against what it knows.
 */
function ViewFrame({ id, sel, pick }: { id: string; sel: Sel; pick: (s: Sel) => void }) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [code, setCode] = useState<{ code: string } | { problem: string }>();
	const [error, setError] = useState<string>();
	const [ready, setReady] = useState(false);
	const live = useRef({ sel, pick });
	live.current = { sel, pick };

	useEffect(() => {
		let gone = false;
		setCode(undefined);
		setError(undefined);
		setReady(false);
		api.viewCode(id).then(
			(r) => !gone && setCode("code" in r ? { code: r.code } : { problem: r.problem }),
			(e) => !gone && setCode({ problem: e instanceof Error ? e.message : String(e) }),
		);
		return () => void (gone = true);
	}, [id]);

	useLayoutEffect(() => {
		const f = frame.current;
		if (!f || !code || !("code" in code)) return;
		const target = (): ViewTarget | undefined => {
			const s = live.current.sel;
			return s?.k === "agent" ? { agent: s.id } : s?.k === "job" ? { work: s.id } : s?.k === "board" ? { board: s.id, ...(s.task !== undefined ? { task: s.task } : {}) } : undefined;
		};
		const stateNow = () => viewStateOf(world, { colorOf, faceOf: viewFaceOf, holdings, selected: target(), dark: document.documentElement.classList.contains("dark"), focused: store.focused });
		const post = (m: unknown) => f.contentWindow?.postMessage(m, "*");
		let loaded = false;
		let sent = 0;
		let pending: number | undefined;
		// The state as it changes, five times a second at most, and nothing while nothing changes: a view
		// counts time from the clock itself.
		const send = () => {
			if (!loaded) return;
			const wait = 200 - (Date.now() - sent);
			if (wait > 0) return void (pending ??= window.setTimeout(() => ((pending = undefined), send()), wait));
			sent = Date.now();
			post({ type: "state", state: stateNow() });
		};
		const unsubscribe = world.subscribe(send);
		const hear = (h: ViewHappening) => loaded && post({ type: "happening", happening: h });
		happenings.add(hear);
		const onMessage = (e: MessageEvent) => {
			// Only the frame this panel made speaks to it; what it says is checked, never taken at its word.
			if (e.source !== f.contentWindow) return;
			const m = e.data as { type?: unknown; target?: unknown; message?: unknown };
			if (m?.type === "booted" && !loaded) {
				loaded = true;
				post({ type: "load", code: code.code, state: stateNow() });
			} else if (m?.type === "ready") setReady(true);
			else if (m?.type === "error") setError(String(m.message ?? "").slice(0, 400));
			else if (m?.type === "select") {
				const t = knownTarget(world, m.target);
				live.current.pick(t && ("agent" in t ? { k: "agent", id: t.agent } : "work" in t ? { k: "job", id: t.work } : { k: "board", id: t.board, task: t.task }));
			} else if (m?.type === "open") {
				const t = knownTarget(world, m.target);
				if (t && "agent" in t) void store.openTab(t.agent, "main");
				else if (t && "work" in t) {
					const j = world.jobs.get(t.work);
					if (j) openJob(j);
				}
			}
		};
		window.addEventListener("message", onMessage);
		return () => {
			unsubscribe();
			if (pending !== undefined) window.clearTimeout(pending);
			happenings.delete(hear);
			window.removeEventListener("message", onMessage);
		};
	}, [code]);

	// What is chosen in the panel goes to the view at once, and so does the window coming to the front or going behind.
	const focused = useModel(store).focused;
	useEffect(() => world.touch(), [sel, focused]);

	if (code && "problem" in code)
		return (
			<Empty data-slot="view-problem" className="absolute inset-0 justify-center-safe overflow-auto select-text">
				<EmptyHeader>
					<EmptyMedia variant="icon"><TriangleAlertIcon /></EmptyMedia>
					<EmptyTitle>Could not show the view {id}</EmptyTitle>
					<EmptyDescription>{code.problem}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	return (
		<>
			{code ? <iframe ref={frame} src="view.html" sandbox="allow-scripts" title={`The view ${id}`} data-slot="view-frame" data-ready={ready || undefined} className="absolute inset-0 size-full border-0" /> : null}
			{ready || error ? null : <ViewFrameSkeleton className="absolute inset-0" />}
			{error ? (
				<Alert variant="destructive" data-slot="view-error" className="absolute inset-x-2 bottom-2 max-h-[calc(100%-1rem)] w-auto overflow-auto wrap-anywhere select-text">
					<TriangleAlertIcon />
					<AlertDescription>The view {id} stopped: {error}</AlertDescription>
				</Alert>
			) : null}
		</>
	);
}

/** A view while its code loads and until it says it is ready: a few blocks, from stock Skeleton. */
export function ViewFrameSkeleton({ className }: { className?: string }) {
	return (
		<div data-slot="view-frame-skeleton" className={cn("grid grid-cols-3 content-start gap-3 bg-background p-4", className)}>
			<Skeleton className="col-span-3 h-6 w-1/3" />
			<Skeleton className="h-24" />
			<Skeleton className="h-24" />
			<Skeleton className="h-24" />
			<Skeleton className="col-span-2 h-16" />
			<Skeleton className="h-16" />
		</div>
	);
}

/** What waits for the owner, on top whatever the lens: each with the way to answer it. */
function NeedsYou({ pick }: { pick: (s: Sel) => void }) {
	const w = useWorld();
	const asks = w.asks();
	// A turn's questions are answered in its conversation: Answer opens it, where their card is.
	const questions = w.questionsOpen();
	if (!asks.length && !questions.length) return null;
	return (
		<div data-slot="needs-you" className="flex flex-none flex-col gap-1 border-b border-line-soft bg-warn-soft px-2 py-1.5">
			{asks.slice(0, 3).map((j) => (
				<Item key={j.id} size="xs" className="py-1">
					<ItemContent className="min-w-0">
						<ItemTitle className="w-full min-w-0">
							<AgentAvatar agent={{ id: j.agent, color: colorOf(j.agent), initials: store.agent(j.agent)?.initials, ...lookOf(store.agent(j.agent)), main: store.agent(j.agent)?.main }} size="xs" />
							<button type="button" className="truncate text-start" onClick={() => pick({ k: "job", id: j.id })}>
								<b>{agentName(j.agent)}</b> asks you: {j.ask!.summary}
							</button>
						</ItemTitle>
					</ItemContent>
					<ItemActions>
						<Button size="xs" onClick={() => store.ask(j.ask!.id)}>Answer</Button>
					</ItemActions>
				</Item>
			))}
			{questions.slice(0, Math.max(0, 3 - asks.length)).map((j) => (
				<Item key={j.id} size="xs" className="py-1">
					<ItemContent className="min-w-0">
						<ItemTitle className="w-full min-w-0">
							<AgentAvatar agent={{ id: j.agent, color: colorOf(j.agent), initials: store.agent(j.agent)?.initials, ...lookOf(store.agent(j.agent)), main: store.agent(j.agent)?.main }} size="xs" />
							<button type="button" className="truncate text-start" onClick={() => pick({ k: "job", id: j.id })}>
								<b>{agentName(j.agent)}</b> asks you {j.questions === 1 ? "a question" : `${j.questions} questions`}
							</button>
						</ItemTitle>
					</ItemContent>
					<ItemActions>
						<Button size="xs" onClick={() => void store.openTab(j.agent, j.session)}>Answer</Button>
					</ItemActions>
				</Item>
			))}
			{asks.length + questions.length > 3 ? <span className="px-3 text-xs text-muted-foreground">and {asks.length + questions.length - 3} more</span> : null}
		</div>
	);
}

// ---- the inspector: what is chosen, or what happened ----------------------------------------------------------------------

function Inspector({ sel, pick }: { sel: Sel; pick: (s: Sel) => void }) {
	const w = useWorld();
	const now = useNow(1000);
	const subject = sel ? `${sel.k}:${sel.id}:${sel.k === "board" ? sel.task ?? "" : ""}` : "feed";
	return (
		<ScrollArea key={subject} data-slot="view-inspector" data-showing={sel?.k === "board" ? "board" : sel?.k === "job" && w.jobs.get(sel.id) ? "job" : sel?.k === "agent" && w.places.get(sel.id) ? "agent" : "feed"} data-id={sel?.id} data-task={sel?.k === "board" ? sel.task : undefined} className="h-full min-w-0 *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent className="flex flex-col gap-1.5 p-3 text-xs wrap-anywhere">
				{sel?.k === "board" ? <BoardDetail id={sel.id} task={sel.task} pick={pick} /> : sel?.k === "job" && w.jobs.get(sel.id) ? <JobDetail j={w.jobs.get(sel.id)!} now={now} pick={pick} /> : sel?.k === "agent" && w.places.get(sel.id) ? (isSeeded() ? <AgentDetail id={sel.id} now={now} pick={pick} /> : <AgentDetail skeleton />) : <Feed now={now} pick={pick} />}
			</ScrollContent>
		</ScrollArea>
	);
}

function Feed({ now, pick }: { now: number; pick: (s: Sel) => void }) {
	const w = useWorld();
	const lines = w.lines.slice(-30).reverse();
	return (
		<>
			<div className="flex items-baseline gap-2">
				<span className="font-medium text-muted-foreground">Activity</span>
				{lines.some((l) => l.job !== undefined && w.jobs.has(l.job)) ? <span className="min-w-0 flex-1 text-end text-muted-foreground">Select a job for details.</span> : null}
			</div>
			{!lines.length && !isSeeded() ? (
				<div className="flex flex-col">{[0, 1, 2].map((i) => <JobLine key={i} skeleton />)}</div>
			) : lines.length ? (
				<div className="flex flex-col">
					{lines.map((l, i) => {
						const job = l.job === undefined ? undefined : w.jobs.get(l.job);
						const row = { "data-slot": "view-line", "data-job": l.job, "data-tone": l.tone, className: "flex h-6 items-center gap-2 rounded-sm text-start" };
						const line = (
							<>
								<span className="w-8 flex-none text-end text-muted-foreground tabular-nums">{ago(now + w.skew - l.at)}</span>
								<span className={cn("min-w-0 flex-1 truncate", !job && "text-muted-foreground", l.tone === "ask" && "text-warn", l.tone === "bad" && "text-destructive")}>{l.text}</span>
							</>
						);
						return job ? (
							<button key={`${l.at}:${i}`} type="button" data-action-row {...row} onClick={() => pick({ k: "job", id: job.id })} onDoubleClick={() => openJob(job)}>
								{line}<ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
							</button>
						) : <div key={`${l.at}:${i}`} {...row}>{line}</div>;
					})}
				</div>
			) : (
				<span className="text-muted-foreground">Nothing yet. Ask an agent something and watch it work here. Click an agent or a task for details.</span>
			)}
		</>
	);
}

/** What an agent has and does; with `skeleton`, its shape while the world is seeded. */
export function AgentDetail(props: { id: string; now: number; pick: (s: Sel) => void; skeleton?: false } | { id?: undefined; now?: undefined; pick?: undefined; skeleton: true }) {
	if (props.skeleton) return <AgentDetailSkeleton />;
	return <AgentDetailLive {...props} />;
}

function AgentDetailSkeleton() {
	return (
		<div data-slot="agent-detail-skeleton" className="flex flex-col gap-1.5">
			<div className="flex items-center gap-2">
				<AgentAvatar skeleton size="sm" />
				<Skeleton className="h-4 w-24" />
			</div>
			<Skeleton className="h-3.5 w-2/3" />
			<Skeleton className="mt-1 h-3.5 w-16" />
			<JobLine skeleton />
			<JobLine skeleton />
		</div>
	);
}

function AgentDetailLive({ id, now, pick }: { id: string; now: number; pick: (s: Sel) => void }) {
	const w = useWorld();
	const a = w.places.get(id)!;
	const working = w.working(id);
	const rooms = [...w.rooms.values()].filter((r) => r.agent === id && !r.session.startsWith("_t"));
	const ended = [...w.jobs.values()].filter((j) => j.agent === id && j.finished !== undefined).sort((x, y) => y.finished! - x.finished!).slice(0, 4);
	return (
		<>
			<div className="flex items-center gap-2">
				<AgentAvatar agent={{ id, color: colorOf(id), initials: store.agent(id)?.initials, ...lookOf(store.agent(id)), main: store.agent(id)?.main }} size="sm" />
				<span className="min-w-0 text-sm font-medium">{agentName(id)}</span>
				{a.main ? <Badge variant="secondary">main</Badge> : null}
				<ModeBadge mode={a.mode} />
				<span className="min-w-0 flex-1" />
				<Button variant="outline" size="xs" data-action="open" onClick={() => void store.openTab(id, "main")}><ExternalLinkIcon data-icon="inline-start" />Open</Button>
				<Button variant="ghost" size="icon-xs" aria-label="Back to activity" data-action="back" onClick={() => pick(undefined)}><XIcon /></Button>
			</div>
			{a.description ? <p className="text-muted-foreground">{a.description}</p> : null}
			<span className="mt-1 font-medium text-muted-foreground">{working.length ? `Working: ${working.length}` : "Idle"}</span>
			{working.map((j) => <JobLine key={j.id} j={j} now={now} pick={pick} />)}
			{rooms.length ? <span className="mt-1 font-medium text-muted-foreground">Conversations pine has open</span> : null}
			{rooms.map((r) => (
				<button key={r.session} type="button" data-action-row disabled={r.session.endsWith("~u")} className="flex min-h-6 items-center gap-2 rounded-sm text-start disabled:text-muted-foreground" onClick={() => !r.session.endsWith("~u") && void store.openTab(id, r.session, true, true, undefined, false, true)}>
					{r.busy ? <Pulse className="size-1.5" /> : <span className="size-1.5 flex-none" />}
					<span className="min-w-0 flex-1 truncate">{r.session.endsWith("~u") ? `${r.session.slice(0, -2)} (started from outside)` : r.session}</span>
					{r.outside ? <TriangleAlertIcon className="size-3 shrink-0 text-warn" aria-label="read outside content" /> : null}
					<span className="text-muted-foreground">{r.mode}</span>
				</button>
			))}
			{ended.length ? <span className="mt-1 font-medium text-muted-foreground">Lately</span> : null}
			{ended.map((j) => <JobLine key={j.id} j={j} now={now} pick={pick} />)}
		</>
	);
}

/** One piece of work on a line; with `skeleton`, a line's shape while the world is seeded. */
export function JobLine(props: { j: Job; now: number; pick: (s: Sel) => void; skeleton?: false } | { j?: undefined; now?: undefined; pick?: undefined; skeleton: true }) {
	if (props.skeleton)
		return (
			<div data-slot="job-line-skeleton" className="flex h-6 items-center gap-1.5">
				<Skeleton className="size-3.5 flex-none rounded-sm" />
				<Skeleton className="h-3.5 flex-1" />
				<Skeleton className="h-3.5 w-12 flex-none" />
			</div>
		);
	return <JobLineLive {...props} />;
}

function JobLineLive({ j, now, pick }: { j: Job; now: number; pick: (s: Sel) => void }) {
	const w = useWorld();
	const end = j.finished ?? now + w.skew;
	return (
		<button type="button" data-action-row onClick={() => pick({ k: "job", id: j.id })} onDoubleClick={() => openJob(j)} className={cn("flex min-h-6 items-center gap-1.5 rounded-sm text-start", ENDED.includes(j.doing) && "text-muted-foreground")}>
			<FromIcon from={j.from} />
			<span className="min-w-0 flex-1 truncate">{j.label || "(no text)"}</span>
			<Marks j={j} />
			<span className={cn("flex max-w-1/2 items-center gap-1", j.doing === "asking" && "text-warn")}><DoingIcon j={j} />{doingText(j, w)}</span>
			<span className="w-7 flex-none text-end text-muted-foreground tabular-nums">{ago(end - j.started)}</span>
		</button>
	);
}

/**
 * A board, or one of its tasks, in the words that stand on it. The view that asked for it knows none of them: it named
 * a board and a task by their numbers, and the panel reads the rest from pine itself. Text of an agent's, drawn as text.
 */
function BoardDetail({ id, task, pick }: { id: number; task?: number; pick: (s: Sel) => void }) {
	const w = useWorld();
	const row = w.boards.find((b) => b.id === id);
	// Read again whenever the board changes: the counts, states and progress timestamps the world keeps say when.
	const stamp = row ? JSON.stringify([row.counts, row.tasks.map((t) => [t.state, t.progress?.current, t.progress?.total, t.progress?.etaSec, t.progress?.updatedAt])]) : "";
	const view = useLoad(() => api.board(id), [id, stamp]);
	const v = view.data?.board.id === id ? view.data : undefined;
	const t = v && task !== undefined ? v.tasks.find((x) => x.id === task) : undefined;
	const notes = v ? v.notes.filter((n) => (t ? n.about === t.id : n.about === undefined)) : [];
	const head = (
		<div className="flex items-center gap-2">
			<ClipboardListIcon className="size-4 flex-none text-muted-foreground" />
			<span className="flex min-w-0 flex-1 flex-col text-sm font-medium">
				<span className={cn("truncate", t && "text-xs font-normal text-muted-foreground")} title={v ? boardLabel(v.board) : undefined}>{v ? boardLabel(v.board) : "Board"}</span>
				{t ? <span className="tabular-nums">Task #{t.id}</span> : null}
			</span>
			{t ? <Button variant="outline" size="xs" onClick={() => pick({ k: "board", id })}>The whole board</Button> : null}
			<Button variant="ghost" size="icon-xs" aria-label="Back to activity" data-action="back" onClick={() => pick(undefined)}><XIcon /></Button>
		</div>
	);
	if (!v)
		return (
			<>
				{head}
				{view.error ? (
					<span className="text-muted-foreground">{view.error}</span>
				) : (
					<div data-slot="board-detail-skeleton" className="flex flex-col gap-1.5">
						<Skeleton className="h-3.5 w-2/3" />
						<Skeleton className="h-3.5 w-1/2" />
						<Skeleton className="h-3.5 w-3/4" />
					</div>
				)}
			</>
		);
	if (t)
		return (
			<>
				{head}
				<p data-slot="view-task-text" className="whitespace-pre-wrap select-text">{t.text}</p>
				<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 select-text">
					<dt className="text-muted-foreground">Now</dt>
					<dd className={cn(t.state === "blocked" && "text-warn", t.state === "failed" && "text-destructive")}>{taskLine(t)}</dd>
					{t.progress ? <><dt className="text-muted-foreground">Progress</dt><dd><TaskProgress progress={t.progress} /></dd></> : null}
					<dt className="text-muted-foreground">Posted by</dt>
					<dd>{t.by === "owner" ? "you" : t.by}{t.outside ? " · after reading outside content" : ""}</dd>
					{t.after.length ? <><dt className="text-muted-foreground">Comes after</dt><dd>{t.after.map((a) => <button key={a} type="button" data-action-row className="mr-1.5 min-h-6 rounded-sm hover:underline" onClick={() => pick({ k: "board", id, task: a })}>#{a}</button>)}</dd></> : null}
					{t.result ? <><dt className="text-muted-foreground">{t.state === "blocked" ? "Question" : t.state === "failed" ? "Why" : "Result"}</dt><dd className="whitespace-pre-wrap">{t.result}</dd></> : null}
				</dl>
				{notes.length ? <span className="mt-1 font-medium text-muted-foreground">Notes on this task</span> : null}
				{notes.map((n) => <p key={n.id} className="whitespace-pre-wrap break-words"><span className="text-muted-foreground">{n.by === "owner" ? "you" : n.by}: </span>{n.text}</p>)}
			</>
		);
	return (
		<>
			{head}
			<span className="text-muted-foreground">{v.tasks.length ? `${v.tasks.filter((x) => x.state === "done").length} of ${v.tasks.length} tasks done` : "No tasks yet"}</span>
			{v.tasks.length ? (
				<div className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2">
					{v.tasks.map((x) => (
						<button key={x.id} type="button" data-action-row className="col-span-2 grid min-h-6 grid-cols-subgrid items-baseline rounded-sm py-1 text-start" onClick={() => pick({ k: "board", id, task: x.id })}>
							<span className="text-muted-foreground tabular-nums">#{x.id}</span>
							<span className="flex min-w-0 flex-col gap-0.5">
								<span className="flex min-w-0 flex-wrap gap-x-2">
									<span className="min-w-0 flex-1 basis-40 truncate">{x.text}</span>
									<span className={cn("text-pretty text-muted-foreground", x.state === "blocked" && "text-warn", x.state === "failed" && "text-destructive")}>{taskLine(x)}</span>
								</span>
								{x.progress ? <TaskProgress progress={x.progress} /> : null}
							</span>
						</button>
					))}
				</div>
			) : null}
			{notes.length ? <span className="mt-1 font-medium text-muted-foreground">Notes for everyone</span> : null}
			{notes.map((n) => <p key={n.id} className="whitespace-pre-wrap break-words"><span className="text-muted-foreground">{n.by === "owner" ? "you" : n.by}: </span>{n.text}</p>)}
		</>
	);
}

function JobDetail({ j, now, pick }: { j: Job; now: number; pick: (s: Sel) => void }) {
	const w = useWorld();
	const parent = j.parent !== undefined ? w.jobs.get(j.parent) : undefined;
	const children = [...w.jobs.values()].filter((c) => c.parent === j.id);
	const mode = w.modeOf(j);
	const own = w.places.get(j.agent)?.mode;
	const outside = w.outside(j);
	const end = j.finished ?? now + w.skew;
	return (
		<>
			<div className="flex items-center gap-2">
				<AgentAvatar agent={{ id: j.agent, color: colorOf(j.agent), initials: store.agent(j.agent)?.initials, ...lookOf(store.agent(j.agent)), main: store.agent(j.agent)?.main }} size="sm" />
				<span className="min-w-0 flex-1 text-sm font-medium">{j.label || "(no text)"}</span>
				<Button variant="outline" size="xs" data-action="open" onClick={() => openJob(j)}><ExternalLinkIcon data-icon="inline-start" />Open</Button>
				<Button variant="ghost" size="icon-xs" aria-label="Back to activity" data-action="back" onClick={() => pick(undefined)}><XIcon /></Button>
			</div>
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 select-text">
				<dt className="text-muted-foreground">Agent</dt>
				<dd><button type="button" className="hover:underline" onClick={() => pick({ k: "agent", id: j.agent })}>{agentName(j.agent)}</button>{j.kind === "subagent" ? ", a sub-agent" : ""}</dd>
				<dt className="text-muted-foreground">Came from</dt>
				<dd className="flex items-start gap-1.5"><span className="flex h-5 shrink-0 items-center"><FromIcon from={j.from} /></span><span className="min-w-0">{fromText(j.from)}{parent ? <> · <button type="button" className="hover:underline" onClick={() => pick({ k: "job", id: parent.id })}>{agentName(parent.agent)}'s work</button></> : null}</span></dd>
				<dt className="text-muted-foreground">Now</dt>
				<dd className={cn("flex items-start gap-1.5", j.doing === "asking" && "text-warn")}><span className="flex h-5 shrink-0 items-center"><DoingIcon j={j} /></span><span className="min-w-0">{doingText(j, w)}{j.subject ? <> <span className="text-muted-foreground">{j.subject}</span></> : null}</span></dd>
				{j.ask ? <><dt className="text-muted-foreground">Question for you</dt><dd className="flex flex-wrap items-start gap-2"><span className="min-w-0 flex-1 basis-32">{j.ask.summary}</span><Button size="xs" onClick={() => store.ask(j.ask!.id)}>Answer</Button></dd></> : null}
				<dt className="text-muted-foreground">Mode</dt>
				<dd>{mode ?? own ?? "?"}{mode && own && mode !== own && stricter(mode, own) ? ` (limited: ${agentName(j.agent)} works in ${own} by default)` : ""}</dd>
				{j.model || j.thinking ? (
					<>
						<dt className="text-muted-foreground">Model</dt>
						<dd className="wrap-anywhere">{[j.model, j.thinking ? `reasoning ${j.thinking}` : ""].filter(Boolean).join(" · ")}</dd>
					</>
				) : null}
				{outside ? <><dt className="text-muted-foreground">Outside content</dt><dd className="text-warn">{outside}: the agent asks before sending anything out</dd></> : null}
				<dt className="text-muted-foreground">Time</dt>
				<dd className="tabular-nums">{ago(end - j.started)}{j.tools ? ` · ${j.tools} tool call${j.tools === 1 ? "" : "s"}` : ""}</dd>
				{j.error ? <><dt className="text-muted-foreground">Error</dt><dd className="text-destructive">{j.error}</dd></> : null}
			</dl>
			{children.length ? <span className="mt-1 font-medium text-muted-foreground">Delegated</span> : null}
			{children.map((c) => <JobLine key={c.id} j={c} now={now} pick={pick} />)}
			<JobRecord j={j} />
		</>
	);
}

/**
 * What the piece of work was given and did, as pine keeps it: the task's text, each thought and tool
 * call with what it returned, and what it wrote, drawn as the conversation draws them. This is the
 * app's own panel, which shows the owner everything; the view above it is told none of it. Read again
 * as the work moves on.
 */
function JobRecord({ j }: { j: Job }) {
	const got = useLoad(() => api.transcript(j.id, true), [j.id, j.doing, j.tools, j.finished]);
	const stats = got.data?.task.meta.stats;
	if (!got.data)
		return got.error ? (
			<span className="mt-1 text-muted-foreground">Could not load the record: {got.error}</span>
		) : (
			<div data-slot="job-record-skeleton" className="mt-1 flex flex-col gap-1.5">
				<Skeleton className="h-3.5 w-24" />
				<Skeleton className="h-3.5 w-3/4" />
				<Skeleton className="h-3.5 w-1/2" />
			</div>
		);
	const entries = got.data.entries;
	return (
		<section data-slot="job-record" className="mt-1 flex flex-col gap-1.5">
			<div className="flex items-baseline gap-2">
				<span className="font-medium text-muted-foreground">Steps</span>
				{stats ? <span data-slot="job-stats" className="min-w-0 flex-1 truncate text-end text-muted-foreground tabular-nums">{count(stats.input)} tokens read · {count(stats.output)} written · {stats.turns} turn{stats.turns === 1 ? "" : "s"}</span> : null}
			</div>
			{entries.length ? (
				<TranscriptEntries
					entries={entries}
					taskId={j.id}
					agent={j.agent}
					live={j.finished === undefined}
					startedAt={got.data.task.started ?? got.data.task.created}
					finishedAt={got.data.task.finished}
					ms={stats?.ms}
				/>
			) : (
				<span className="text-muted-foreground">Nothing yet.</span>
			)}
			{got.data.task.error && !entries.some((e) => e.kind === "text") ? <span className="text-destructive">{got.data.task.error}</span> : null}
		</section>
	);
}

