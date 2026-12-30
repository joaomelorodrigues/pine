import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { useManualSearch } from "./hooks/use-manual-search.ts";
import { useTaskSearch } from "./hooks/use-task-search.ts";
import { COMMANDS } from "./commands.ts";
import { projects } from "./lenses.ts";
import { bridge } from "./bridge.ts";
import { SHOW_IN } from "./FileActions.tsx";
import { computerWord, isLocalHome, localHomeOf, peerHostOf } from "./machines.ts";
import { useNamedLine } from "./lists.tsx";
import { store, useModel } from "./model.ts";
import { highlightSegments, queryWords, scoreText } from "./search.ts";
import { ago, plural, shortcut, tilde } from "./text.ts";
import { navShortcut } from "./nav-history.ts";
import { useSettingsIndex } from "./Settings.tsx";
import { goTo } from "./things.ts";
import { LABELS, NAV_GROUPS, search } from "./settings-index.ts";
import { Skeleton } from "@/components/ui/skeleton";

function Highlighted({ text, query }: { text: string; query: string }) {
	const parts = highlightSegments(text, query);
	if (parts.length === 1 && !parts[0].hit) return <>{text}</>;
	return (
		<>
			{parts.map((p, i) =>
				p.hit ? (
					<span key={i} className="font-medium text-foreground">
						{p.text}
					</span>
				) : (
					<span key={i}>{p.text}</span>
				),
			)}
		</>
	);
}

export function Palette() {
	const s = store;
	const [query, setQuery] = useState("");
	const narrow = useMediaQuery("(width < 32rem)");
	useModel(s);
	// What Settings has, found by the same search as in Settings: asked for once the palette opens.
	const index = useSettingsIndex(true);
	useEffect(() => {
		if (s.local) void s.refreshLocalDaemons();
	}, [s, s.local]);
	const term = query.trim();
	const manual = useManualSearch(term.length >= 3 ? term : "", 200);
	const remoteTasks = useTaskSearch(term.length >= 2 ? term : "", 120, 30);
	const failed = manual.error !== undefined;
	// The first selectable row may arrive with the FTS or manual response, including Try again.
	const line = useNamedLine(`${query}:${manual.loading}:${remoteTasks.loading}:${failed}`);
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const retry = () => {
		// When Try again disappears, cmdk selects the first row but doesn't scroll back to it.
		list.current?.scrollTo(0, 0);
		manual.retry();
	};
	type Row = { id: string; group: string; label: string; about?: string; keys?: string; time?: string; run: () => void; conv?: { agent: string; session: string } };
	const all = useMemo(() => {
		const chat = s.active?.kind === "chat";
		const rows: Row[] = [];
		for (const t of s.tabs) rows.push({ id: `t:${t.id}`, group: "Open tabs", label: t.kind === "chat" ? `${t.agent} · ${s.titleOf(t.agent, t.session)}` : t.kind === "task" ? `${t.agent} task #${t.task}` : t.kind === "settings" ? "Settings" : t.kind === "manual" ? "Manual" : t.kind === "files" ? "Files" : t.kind === "view" ? (s.view ? `Views · ${s.view}` : "Views") : "Events", run: () => s.activate(t), conv: t.kind === "chat" ? { agent: t.agent, session: t.session } : undefined });
		const open = new Set(s.tabs.filter((t) => t.kind === "chat").map((t) => t.key));
		for (const [agent, convs] of s.conversations) for (const c of convs) if (!open.has(`${agent}:${c.session}`)) rows.push({ id: `s:${agent}:${c.session}`, group: "Conversations", label: `${agent} · ${s.titleOf(agent, c.session)}`, time: ago(c.last), about: c.folder, run: () => void s.openTab(agent, c.session, true, true, undefined, false, true), conv: { agent, session: c.session } });
		for (const p of projects(s.allEntries())) {
			const name = s.projectName(p.folder);
			rows.push({ id: `j:${p.folder}`, group: "Projects", label: name, about: tilde(p.folder), run: () => s.showProject(p.folder) });
			for (const w of p.worktrees) rows.push({ id: `w:${w.path}`, group: "Projects", label: `${name} · ${w.branch}`, about: plural(w.entries.length, "conversation"), run: () => void s.openTab(w.entries[0].agent, w.entries[0].c.session, true, true, undefined, false, true) });
		}
		for (const c of COMMANDS) if ((!c.chat || chat) && (!c.available || c.available())) rows.push({ id: `c:${c.name}`, group: "Commands", label: c.title, about: c.about, keys: c.keys, run: () => void c.run("", s.active) });
		if (chat && s.active) {
			const dir = s.active.worktree?.path ?? s.active.folder ?? s.active.workspace;
			const branch = s.branchOf(s.active);
			if (branch) rows.push({ id: "c:copy-branch", group: "Commands", label: "Copy branch name", about: branch, run: () => void s.copyText(branch, `Copied ${branch}.`) });
			if (dir) rows.push({ id: "c:copy-path", group: "Commands", label: "Copy folder path", about: tilde(dir), run: () => void s.copyText(dir, "Copied the path.") });
			if (!s.remote && dir) rows.push({ id: "c:reveal-folder", group: "Commands", label: SHOW_IN[s.platform] ?? SHOW_IN.darwin, about: tilde(dir), run: () => void bridge.reveal(dir) });
		}
		if (s.canGoBack) rows.push({ id: "c:nav-back", group: "Commands", label: "Go back", about: "Return to the previous tab or view", keys: navShortcut("back", s.platform), run: () => void s.goBack() });
		if (s.canGoForward) rows.push({ id: "c:nav-forward", group: "Commands", label: "Go forward", about: "Step forward to the next tab or view", keys: navShortcut("forward", s.platform), run: () => void s.goForward() });
		if (typeof bridge.newWindow === "function") rows.push({ id: "c:new-window", group: "Commands", label: "New window", about: "Open another Pine window", keys: "⌘N", run: () => void bridge.newWindow?.() });
		for (const a of s.agents) rows.push({ id: `a:${a.id}`, group: "Agents", label: `New conversation with ${a.id}`, about: a.description, run: () => void s.newConversation(a.id) });
		for (const id of NAV_GROUPS.flatMap((g) => g.sections)) rows.push({ id: `p:${id}`, group: "Settings", label: `Settings: ${LABELS[id]}`, run: () => void s.command(`settings:${id}`) });
		// The machines whose pine the app can use (Settings > Pair + owner peers + running local daemons), except the one it uses.
		const peerHosts = s.local
			? (s.peersStatus?.peers ?? [])
					.filter((p) => p.trust === "owner" && !(p.sshHost && s.prefs.hosts.includes(p.sshHost)))
					.map((p) => peerHostOf(p.name))
			: [];
		const envHosts = [...(s.local ? [undefined] : []), ...s.prefs.hosts, ...peerHosts, ...(s.local ? s.runningLocalDaemons.map((d) => d.host) : [])];
		for (const host of envHosts)
			if (host !== s.service.host)
				rows.push({
					id: `e:${host ?? ""}`,
					group: "Environments",
					label: `Use the pine ${isLocalHome(host) ? `in ${s.nameOf(host!)}` : `on ${host ? s.nameOf(host) : `this ${computerWord(s.platform)}`}`}`,
					about: isLocalHome(host) ? tilde(localHomeOf(host)!) : undefined,
					run: () => void s.useMachine(host),
				});
		return rows;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [s.active, s.tabs.length, s.canGoBack, s.canGoForward, s.agents, s.titles, s.titled, s.localDaemons, s.prefs.hosts, s.peersStatus?.peers, s.service.host, [...s.conversations.values()].reduce((n, c) => n + c.length, s.conversations.size)]);
	// Wait for conversations, FTS, and the manual before showing “No matches.”
	const loading = !s.titled || s.agents.some((a) => !s.conversations.has(a.id)) || manual.loading || remoteTasks.loading;
	// Combine daemon FTS5 results (full history, BM25-ranked) with local live/in-memory hits so newly arrived
	// messages and older daemons without `/tasks/search` work seamlessly.
	const matches = useMemo(() => {
		const map = new Map<string, { agent: string; session: string; snippet: string; match: string; who: string; ts: number }>();
		for (const m of remoteTasks.hits ?? []) {
			if (!s.agent(m.agent)) continue;
			map.set(`${m.agent}:${m.session}`, { agent: m.agent, session: m.session, snippet: m.snippet, match: m.match, who: m.who, ts: m.ts });
		}
		for (const m of s.searchSaid(term)) {
			const key = `${m.agent}:${m.session}`;
			if (!map.has(key)) map.set(key, m);
		}
		return map;
	}, [term, remoteTasks.hits, s.said, s.agents]);
	const shown = useMemo(() => {
		if (!term) return all;
		const named: Array<{ r: Row; score: number }> = [];
		const described: Array<{ r: Row; score: number }> = [];
		const loose: Array<{ r: Row; score: number }> = [];
		for (const r of all) {
			const score = scoreText(term, r.label, r.about, r.time);
			if (score >= 50) named.push({ r, score });
			else if (score >= 25) described.push({ r, score });
			else if (score > 0) loose.push({ r, score });
		}
		named.sort((a, b) => b.score - a.score);
		described.sort((a, b) => b.score - a.score);
		loose.sort((a, b) => b.score - a.score);
		// A conversation is listed once. One that fits by its name and also holds the words opens at the words.
		const remaining = new Map(matches);
		const byName = named.map(({ r }) => {
			if (!r.conv) return r;
			const key = `${r.conv.agent}:${r.conv.session}`;
			const m = remaining.get(key);
			if (!m) return r;
			remaining.delete(key);
			return { ...r, about: `${m.who}: ${m.snippet}`, time: ago(m.ts), run: () => void s.openFound(m.agent, m.session, m.match || term) };
		});
		const said: Row[] = [...remaining.values()].map((m) => ({
			id: `m:${m.agent}:${m.session}`,
			group: "In conversations",
			label: `${m.agent} · ${s.titleOf(m.agent, m.session)}`,
			about: `${m.who}: ${m.snippet}`,
			time: ago(m.ts),
			run: () => void s.openFound(m.agent, m.session, m.match || term),
		}));
		const settings: Row[] = search(index, term).slice(0, 8).map((e) => ({ id: `f:${e.id}`, group: "In Settings", label: e.title, about: e.path.join(" › "), run: () => goTo(e.place) }));
		const hasOtherHits = byName.length > 0 || said.length > 0 || settings.length > 0;
		const multiWord = queryWords(term).length >= 2;
		// Keep manual hits relevant: drop weak partial manual matches when searching multi-word phrases
		// that already matched conversations, commands, or settings.
		const filteredManual = (manual.hits ?? []).filter((h) => {
			if (multiWord && hasOtherHits && h.coverage !== undefined && h.coverage < 0.65) return false;
			if (hasOtherHits && h.score !== undefined && h.score < 8 && (h.coverage === undefined || h.coverage < 1)) return false;
			return true;
		});
		const read: Row[] = filteredManual.slice(0, 4).map((h) => ({ id: `r:${h.id}`, group: "In the manual", label: h.title, about: h.where.split(" › ").slice(1).join(" › ") || undefined, run: () => s.openManual({ chapter: h.chapter, section: h.section, row: h.row ? h.title : undefined }) }));
		const notListed = (r: Row) => !r.conv || !matches.has(`${r.conv.agent}:${r.conv.session}`);
		// Conversations and Settings rank ahead of manual docs so exact thread matches are never buried under manual hits.
		return [
			...byName,
			...said,
			...settings,
			...described.map((x) => x.r).filter(notListed),
			...read,
			...loose.map((x) => x.r).filter(notListed),
		].slice(0, 80);
	}, [term, all, matches, index, manual.hits]);
	const empty = !shown.length && !failed;
	useEffect(() => {
		// A lone retry leaves the ID that useNamedLine put directly on the input.
		if (empty) input.current?.removeAttribute("aria-activedescendant");
	}, [empty]);
	// Rows that follow each other under the same heading are one group.
	const groups: Array<{ name: string; rows: Row[] }> = [];
	for (const r of shown) groups.at(-1)?.name === r.group ? groups.at(-1)!.rows.push(r) : groups.push({ name: r.group, rows: [r] });
	const close = () => ((s.palette = false), s.touch());
	const run = (r: Row) => (close(), r.run());
	return (
		<CommandDialog open onOpenChange={(open) => open || close()} title="Search everything" description="Find conversations by name or content, plus commands, agents and settings" className="command-dialog-fit sm:max-w-xl">
			<Command {...line} shouldFilter={false} loop>
				<CommandInput ref={input} aria-label="Search everything" placeholder={narrow ? "Search Pine" : "Search conversations, commands, agents and settings"} value={query} onValueChange={setQuery} />
				<CommandList ref={list} className="scroll-fade">
					{groups.map((g, n) => (
						<CommandGroup key={`${n}:${g.name}`} heading={g.name}>
							{g.rows.map((r) => (
								<CommandItem key={r.id} value={r.id} onSelect={() => run(r)} className="[&>svg]:hidden">
									<span className="min-w-0 truncate">{r.conv && !s.titleKnown(r.conv.agent, r.conv.session) ? <>{r.conv.agent} · <Skeleton className="inline-block h-3 w-24 align-middle" /></> : r.label}</span>
									{r.about ? <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{term && r.group === "In conversations" ? <Highlighted text={r.about} query={term} /> : r.about}</span> : null}
									{r.time ? <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{r.time}</span> : null}
									{r.keys ? <CommandShortcut className="shrink-0 whitespace-nowrap">{shortcut(r.keys)}</CommandShortcut> : null}
								</CommandItem>
							))}
						</CommandGroup>
					))}
					{loading && !shown.length ? (
						<div aria-busy="true" aria-label={manual.loading ? "Searching the manual" : "Loading conversations"} className="flex flex-col gap-1">
							{["w-1/2", "w-2/3", "w-2/5"].map((w) => <div key={w} className="flex h-8 items-center px-2.5"><Skeleton className={cn("h-4", w)} /></div>)}
						</div>
					) : null}
					{failed ? (
						<CommandGroup heading="Could not search the manual">
							<CommandItem value="retry:manual" onMouseDown={(e) => e.preventDefault()} onSelect={retry} className="[&>svg]:hidden">Try again</CommandItem>
						</CommandGroup>
					) : null}
					{empty && !loading ? <CommandEmpty>No matches.</CommandEmpty> : null}
				</CommandList>
			</Command>
		</CommandDialog>
	);
}
