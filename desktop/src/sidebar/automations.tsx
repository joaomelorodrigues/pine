import { ClockIcon, FolderIcon, type LucideIcon, MailIcon, RadarIcon, RssIcon, SearchIcon, SendIcon, WaypointsIcon, ZapIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarGroup, SidebarMenu } from "@/components/ui/sidebar";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { api, type Route, type Schedule, type SourceInfo } from "../api.ts";
import { type Automation, automationKey, type AutomationSection, automationSections, EVERY, KIND_LABEL, sourceFailing, subscriber } from "../lenses.ts";
import { store, useModel } from "../model.ts";
import { EMPTY_TILE_STATUS } from "../standing.ts";
import { ago, oneLine, shortAgo, until } from "../text.ts";
import { changed, goTo, LISTS, openThing, routeSaid, sourcePlace, whenShort } from "../things.ts";
import { useLoad } from "../use-load.ts";
import { AddButton, AddMenu, oneAgent } from "./add-menu.tsx";
import { ConversationsSkeleton, EntryRows, LensEmpty, LensRow, type MenuPoint } from "./rows.tsx";
import { AgentLabel, LensSection } from "./section.tsx";
import { agentName } from "../agent-names.ts";

const SOURCE_ICON: Record<string, LucideIcon> = {
	telegram: SendIcon,
	slack: SendIcon,
	matrix: SendIcon,
	discord: SendIcon,
	zulip: SendIcon,
	mail: MailIcon,
	smtp: MailIcon,
	feed: RssIcon,
	folder: FolderIcon,
	ftp: FolderIcon,
};

/** Last loaded automations snapshot per host, so switching lenses back renders immediately while refreshing. */
let cached: { host: string; sources: SourceInfo[]; schedules: Schedule[]; routes: Route[] } | undefined;

let mounts = 0;

const currentAutomations = () => (cached?.host === (store.service.host ?? "") ? cached : undefined);

/** How many automations each filter keeps, from what the list last loaded (the filter menu opens over a loaded list). */
export const automationCounts = () => store.filterCounts("automations", currentAutomations());

/** Whether the Automations lens has nothing to filter or group in the toolbar. */
export function automationsEmpty() {
	const lists = currentAutomations();
	if (!lists) return { empty: true, unfilteredEmpty: true };
	const view = store.lensView("automations");
	const order = store.scopedAgents().map((a) => a.id);
	const main = store.agents.find((a) => a.main)?.id ?? "main";
	const { sections, woke } = store.automationSections(lists);
	const empty = sections.length === 0 && woke.length === 0;
	const unfilteredEmpty = view.filters.length === 0 && !store.isSearching() ? empty : automationSections("none", lists, { scope: store.scope, order, filters: [], main }).length === 0;
	return { empty, unfilteredEmpty };
}

export function AutomationItems() {
	const defaultAgent = () => oneAgent()?.id;
	return (
		<>
			<DropdownMenuItem data-lens-action="source" onClick={() => openThing({ kind: "source", defaultAgent: defaultAgent() })}>
				<RadarIcon />
				New source
			</DropdownMenuItem>
			<DropdownMenuItem data-lens-action="schedule" onClick={() => openThing({ kind: "schedule", defaultAgent: defaultAgent() })}>
				<ClockIcon />
				New schedule
			</DropdownMenuItem>
			<DropdownMenuItem data-lens-action="route" onClick={() => openThing({ kind: "route", defaultAgent: defaultAgent() })}>
				<WaypointsIcon />
				New route
			</DropdownMenuItem>
		</>
	);
}

const NewAutomationButton = () => <AddButton action="new-automation" label="New automation"><AutomationItems /></AddButton>;

export function AutomationsNew() {
	return (
		<AddMenu label="New automation" disabled={store.loadingWorkspace}>
			<AutomationItems />
		</AddMenu>
	);
}

function routeTarget(r: Route): string | undefined {
	return r.agent ?? r.run?.agent ?? (r.set ? "state" : r.ask ? (r.publish?.topic ?? "decide") : r.call ? (r.publish?.topic ?? "ask") : r.publish?.topic);
}

function AutomationRow({ kind, name, to, failed, trail, ...props }: { kind: string; name: string; icon: LucideIcon; to?: string; about: string; trail?: string; failed?: boolean; onOpen: () => void; onMenu: (where?: MenuPoint) => void }) {
	return <LensRow {...props} data-automation={kind} data-name={name} title={name} sub={to ? `→ ${to}` : undefined} trail={failed ? undefined : trail} standing={failed ? "failed" : undefined} />;
}

export function AutomationsBody() {
	const s = useModel(store);
	if (s.waitingForDaemon) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	return <AutomationsBodyLoaded />;
}

function AutomationsBodyLoaded() {
	const s = store;
	useModel(LISTS);
	const host = s.service.host ?? "";
	const [mount] = useState(() => ++mounts);
	const [tick, setTick] = useState(0);
	const [now, setNow] = useState(() => Date.now());
	const loaded = useLoad(async () => {
		const [sources, schedules, routes] = await Promise.all([api.sources(), api.schedules(), api.routes()]);
		cached = { host, sources, schedules, routes };
		s.touch();
		return cached;
	}, [host, LISTS.v, mount, tick]);
	const data = loaded.data ?? (cached?.host === host ? cached : undefined);
	useEffect(() => {
		const id = window.setInterval(() => {
			const t = Date.now();
			setNow(t);
			if (cached?.host === host && cached.schedules.some((x) => x.next && x.next <= t)) setTick((n) => n + 1);
		}, 30_000);
		return () => window.clearInterval(id);
	}, [host]);
	if (!data && loaded.loading) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	if (!data && loaded.error) {
		return (
			<div data-slot="lens-list" data-lens="automations" className="flex flex-col">
				<LensEmpty icon={ZapIcon} title="Could not load automations" actions={<Button variant="outline" size="sm" onClick={loaded.reload}>Retry</Button>}>
					{loaded.error}
				</LensEmpty>
			</div>
		);
	}
	const lists = data ?? { sources: [], schedules: [], routes: [] };
	const { sections, woke } = s.automationSections(lists);
	const openSource = (x: SourceInfo) => goTo(sourcePlace(x, Boolean(s.agent(x.scope))));
	const removeOne = async (kind: string, name: string, run: () => Promise<unknown>) => {
		const sure = await s.pick({ title: `Remove the ${kind} ${name}?`, items: [{ value: "yes", label: "Remove", tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (sure !== "yes") return;
		if (await s.attempt(run)) {
			s.flash(`Removed the ${kind} ${name}.`);
			changed();
		}
	};
	const menuFor = async (a: Automation, where?: MenuPoint) => {
		if (a.kind === "source") {
			const x = a.source;
			const items: MenuEntry[] = [
				{ id: "open", label: "Open in Settings" },
				...(x.topic ? [{ id: "events", label: "Show in Event Log" }] : []),
				{ id: "sep", label: "", separator: true },
				{ id: "remove", label: "Remove Source…", danger: true },
			];
			const picked = await contextMenu(items, where);
			if (picked === "open") openSource(x);
			else if (picked === "events") void s.openEvents(`${x.topic}/#`);
			else if (picked === "remove") await removeOne("source", x.name, () => api.removeSource(x.name, x.scope === "global" ? undefined : x.scope));
			return;
		}
		if (a.kind === "schedule") {
			const x = a.schedule;
			const hasChat = x.scope !== "global" && x.session !== "new";
			const items: MenuEntry[] = [
				{ id: "edit", label: "Edit…" },
				...(hasChat ? [{ id: "chat", label: "Open Conversation" }] : []),
				{ id: "sep", label: "", separator: true },
				{ id: "remove", label: "Remove Schedule…", danger: true },
			];
			const picked = await contextMenu(items, where);
			if (picked === "edit") openThing({ kind: "schedule", schedule: x });
			else if (picked === "chat") void s.openTab(x.scope, x.session ?? "main");
			else if (picked === "remove") await removeOne("schedule", x.name, () => api.removeSchedule(x.name, x.scope === "global" ? undefined : x.scope));
			return;
		}
		const r = a.route;
		const hasChat = Boolean(r.agent && r.session !== "new");
		const items: MenuEntry[] = [
			{ id: "edit", label: "Edit…" },
			...(r.on[0] ? [{ id: "events", label: "Show in Event Log" }] : []),
			...(hasChat ? [{ id: "chat", label: "Open Conversation" }] : []),
			{ id: "sep", label: "", separator: true },
			{ id: "remove", label: "Remove Route…", danger: true },
		];
		const picked = await contextMenu(items, where);
		if (picked === "edit") openThing({ kind: "route", route: r });
		else if (picked === "events" && r.on[0]) void s.openEvents(r.on[0]);
		else if (picked === "chat" && r.agent) void s.openTab(r.agent, r.session ?? "main");
		else if (picked === "remove") await removeOne("route", r.name, () => api.removeRoute(r.name));
	};
	const row = (a: Automation) => {
		if (a.kind === "source") {
			const x = a.source;
			const failing = sourceFailing(x);
			const disabled = x.error === "disabled";
			const detail = failing ? (x.error && x.error !== "disabled" ? x.error : x.status) : disabled ? "disabled" : x.last ? `Last reported ${ago(x.last.ts)}` : "Nothing reported yet";
			const trail = disabled ? "disabled" : x.last ? shortAgo(x.last.ts) : undefined;
			return (
				<AutomationRow
					key={automationKey(a)}
					kind="source"
					name={x.name}
					icon={SOURCE_ICON[x.type] ?? RadarIcon}
					to={x.subscribers.map((who) => (who === EVERY ? who : subscriber(who).agent)).filter((who, i, list) => list.indexOf(who) === i).join(", ")}
					about={`${x.name} (${x.type})${x.description ? `: ${x.description}` : ""}. ${detail}`}
					trail={trail}
					failed={failing}
					onOpen={() => openSource(x)}
					onMenu={(where) => void menuFor(a, where)}
				/>
			);
		}
		if (a.kind === "schedule") {
			const x = a.schedule;
			const trail = x.paused ? "paused" : x.next ? until(x.next) : x.start ? "at start" : undefined;
			return (
				<AutomationRow
					key={automationKey(a)}
					kind="schedule"
					name={x.name}
					icon={ClockIcon}
					to={x.scope === "global" ? EVERY : x.scope}
					about={`${x.name}: ${whenShort(x)}${x.task ? ` · ${oneLine(x.task)}` : ""}`}
					trail={trail}
					onOpen={() => openThing({ kind: "schedule", schedule: x })}
					onMenu={(where) => void menuFor(a, where)}
				/>
			);
		}
		const r = a.route;
		const said = routeSaid(r);
		return (
			<AutomationRow
				key={automationKey(a)}
				kind="route"
				name={r.name}
				icon={WaypointsIcon}
				to={routeTarget(r)}
				about={`when ${said.when}: ${said.then}`}
				onOpen={() => openThing({ kind: "route", route: r })}
				onMenu={(where) => void menuFor(a, where)}
			/>
		);
	};
	// `now` keeps relative trails (`shortAgo`, `until`) re-rendered on the 30s tick.
	void now;
	const nothing = !lists.sources.length && !lists.schedules.length && !lists.routes.length;
	const view = s.lensView("automations");
	const sole = s.soleAgent();
	const filtered = view.filters.length > 0;
	const q = s.searchQuery.trim();
	const searching = q.length > 0;
	const scoped = s.scope.length > 0;
	const renderSection = (section: AutomationSection, depth = 0) => {
		const failed = section.items.filter((a) => a.kind === "source" && sourceFailing(a.source)).length;
		return (
			<LensSection key={section.key} nested={depth > 0} name={section.key} agent={section.agent} label={section.kind ? KIND_LABEL[section.kind] : section.agent ? <AgentLabel id={section.agent} status={{ ...EMPTY_TILE_STATUS, failed }} /> : undefined} standing={failed > 0 ? "failed" : undefined}>
				{section.children?.length ? section.children.map((child) => renderSection(child, depth + 1)) : <SidebarMenu>{section.items.map((a) => row(a))}</SidebarMenu>}
			</LensSection>
		);
	};

	return (
		<div data-slot="lens-list" data-lens="automations" data-group-by={s.groupBys("automations").join(",")} className="flex flex-col">
			{nothing ? (
				<LensEmpty icon={ZapIcon} title="Nothing runs by itself" actions={<NewAutomationButton />}>
					Ask an agent to watch something or to do something at a time: “watch ~/Scans”, “every morning at 7, read my mail”.
				</LensEmpty>
			) : sections.length || woke.length ? null : (
				<LensEmpty
					icon={searching ? SearchIcon : ZapIcon}
					title={searching ? "No matches" : "No automations"}
					actions={
						searching ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-search" onClick={() => s.closeSearch()}>Clear search</Button>
								{filtered ? <Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("automations")}>Clear filters</Button> : null}
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : filtered ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("automations")}>Clear filters</Button>
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : (
							<>
								<NewAutomationButton />
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						)
					}
				>
					{searching ? `No automations match “${q}”.` : filtered ? "No source has an error right now." : sole ? `${agentName(sole.id)} has no sources, schedules or routes yet.` : "None of the picked agents has sources, schedules or routes yet."}
				</LensEmpty>
			)}
			{sections.map((section) => renderSection(section))}
			{woke.length ? <LensSection name="woke" label="Recently woke" standing={s.entriesStanding(woke)}><EntryRows label="Conversations that sources, schedules and routes wake" entries={woke} /></LensSection> : null}
		</div>
	);
}
