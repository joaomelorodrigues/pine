import { ClipboardListIcon, EllipsisIcon, ListChecksIcon, type LucideIcon, PlusIcon, TargetIcon, UsersIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { StatusMark } from "@/components/status-mark";
import { api } from "./api.ts";
import { boardLabel } from "./Board.tsx";
import { EVERY, type WorkItem, workKey, workOwners, workStanding } from "./entries.ts";
import { store, useModel, WORK } from "./model.ts";
import { Failed, FLUSH_LIST, Section, SettingsItem } from "./settings-parts.tsx";
import { boardCountsSummary, workMenu } from "./sidebar/work.tsx";
import { oneLine } from "./text.ts";
import { useLoad } from "./use-load.ts";
import { agentName } from "./agent-names.ts";

type Kind = WorkItem["kind"];

const KINDS: Array<{ kind: Kind; title: string; about: (agent: string) => string; icon: LucideIcon; add?: { label: string; run: (agent: string) => void } }> = [
	{ kind: "board", title: "Boards", about: (a) => `Task lists ${agentName(a)} works from, and the ones shared by all agents.`, icon: ClipboardListIcon, add: { label: "New task", run: (agent) => void store.openBoardTaskDraft({ agent }) } },
	{ kind: "goal", title: "Goals", about: (a) => `What ${agentName(a)} keeps working on until it is met.`, icon: TargetIcon, add: { label: "New goal", run: (agent) => void store.openGoalDraft({ agent }) } },
	{ kind: "swarm", title: "Swarms", about: (a) => `Jobs ${agentName(a)} splits between several copies of itself.`, icon: UsersIcon, add: { label: "New swarm", run: (agent) => void store.openSwarmDraft({ agent }) } },
	{ kind: "todos", title: "Step lists", about: (a) => `The steps ${agentName(a)} set itself in its conversations.`, icon: ListChecksIcon },
];

/** One item in words: what it is, how far it is, and what a click opens. */
function said(w: WorkItem): { title: string; tag?: ReactNode; about: string; open: () => void } {
	const s = store;
	if (w.kind === "board") {
		const b = w.board;
		return { title: boardLabel(b), tag: b.scope === "global" ? <Badge variant="outline">{EVERY}</Badge> : undefined, about: boardCountsSummary(b), open: () => void s.openBoard(b) };
	}
	if (w.kind === "todos") {
		const t = w.todos;
		const done = t.items.filter((i) => i.status === "done").length;
		const now = t.items.find((i) => i.status === "in_progress") ?? t.items.find((i) => i.status === "pending");
		return { title: s.titleOf(t.agent, t.session), about: `${done} of ${t.items.length} done${now ? ` · ${oneLine(now.text)}` : ""}`, open: () => void s.openTab(t.agent, t.session) };
	}
	const x = w.kind === "goal" ? w.goal : w.swarm;
	return { title: oneLine(x.objective), about: `${x.status} · round ${x.round} of ${x.until} · ${s.titleOf(x.agent, x.session)}`, open: () => void s.openTab(x.agent, x.session) };
}

/** The Work tab of an agent's page: its boards, goals, swarms and step lists, and the boards all agents share. */
export function AgentWork({ agent }: { agent: string }) {
	useModel(WORK);
	useModel(store);
	const load = useLoad(() => api.work(), [agent, WORK.v]);
	if (load.error && !load.data) return <Failed error={load.error} />;
	const lists = load.data;
	const all: WorkItem[] = lists
		? [
			...lists.boards.map((board) => ({ kind: "board" as const, board })),
			...lists.goals.map((goal) => ({ kind: "goal" as const, goal })),
			...lists.swarms.map((swarm) => ({ kind: "swarm" as const, swarm })),
			...lists.todos.filter((t) => t.items.length).map((todos) => ({ kind: "todos" as const, todos })),
		]
		: [];
	const mine = all.filter((w) => workOwners(w).some((who) => who === agent || who === EVERY));
	return KINDS.map(({ kind, title, about, icon: Icon, add }) => {
		const items = mine.filter((w) => w.kind === kind);
		return (
			<Section
				key={kind}
				title={title}
				about={about(agent)}
				data-find={kind === "board" ? "agent-work" : undefined}
				flush
				actions={add ? <Button variant="outline" size="sm" data-action={`new-${kind}`} onClick={() => add.run(agent)}><PlusIcon data-icon="inline-start" />{add.label}</Button> : undefined}
			>
				{!lists ? <SettingsItem skeleton variant="default" /> : items.length ? (
					<ItemGroup className={FLUSH_LIST}>
						{items.map((w, i) => {
							const x = said(w);
							const standing = workStanding(w);
							return (
								<Fragment key={workKey(w)}>
									{i ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										variant="default"
										data-work={kind}
										media={<Icon className="size-4 text-muted-foreground" />}
										title={<>{x.title}{x.tag}{standing ? <StatusMark standing={standing} /> : null}</>}
										description={x.about}
										actions={
											<>
												<Button variant="ghost" size="sm" onClick={x.open}>Open</Button>
												<Button variant="ghost" size="icon-sm" aria-label={`More options for ${x.title}`} onClick={(e) => {
													const at = e.currentTarget.getBoundingClientRect();
													void workMenu(w, { x: at.left, y: at.bottom });
												}}><EllipsisIcon /></Button>
											</>
										}
									/>
								</Fragment>
							);
						})}
					</ItemGroup>
				) : null}
			</Section>
		);
	});
}
