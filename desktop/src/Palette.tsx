import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { useManualSearch } from "./hooks/use-manual-search.ts";
import { COMMANDS } from "./commands.ts";
import { projects } from "./lenses.ts";
import { bridge } from "./bridge.ts";
import { SHOW_IN } from "./FileActions.tsx";
import { computerWord, isLocalHome, localHomeOf, peerHostOf } from "./machines.ts";
import { useNamedLine } from "./lists.tsx";
import { store, useModel } from "./model.ts";
import { ago, fuzzy, plural, shortcut, tilde } from "./text.ts";
import { navShortcut } from "./nav-history.ts";
import { useSettingsIndex } from "./Settings.tsx";
import { goTo } from "./things.ts";
import { LABELS, NAV_GROUPS, search } from "./settings-index.ts";
import { Skeleton } from "@/components/ui/skeleton";
import { agentName } from "./agent-names.ts";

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
	const failed = manual.error !== undefined;
	// The first selectable row may arrive with the manual response, including Try again.
	const line = useNamedLine(`${query}:${manual.loading}:${failed}`);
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
		for (const t of s.tabs) rows.push({ id: `t:${t.id}`, group: "Open tabs", label: t.kind === "chat" ? `${agentName(t.agent)} · ${s.titleOf(t.agent, t.session)}` : t.kind === "task" ? `${agentName(t.agent)} task #${t.task}` : t.kind === "settings" ? "Settings" : t.kind === "manual" ? "Manual" : t.kind === "files" ? "Files" : "Events", run: () => s.activate(t), conv: t.kind === "chat" ? { agent: t.agent, session: t.session } : undefined });
		const open = new Set(s.tabs.filter((t) => t.kind === "chat").map((t) => t.key));
		for (const [agent, convs] of s.conversations) for (const c of convs) if (!open.has(`${agent}:${c.session}`)) rows.push({ id: `s:${agent}:${c.session}`, group: "Conversations", label: `${agentName(agent)} · ${s.titleOf(agent, c.session)}`, time: ago(c.last), about: c.folder, run: () => void s.openTab(agent, c.session, true, true, undefined, false, true), conv: { agent, session: c.session } });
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
		for (const a of s.agents) rows.push({ id: `a:${a.id}`, group: "Agents", label: `New conversation with ${agentName(a.id)}`, about: a.description, run: () => void s.newConversation(a.id) });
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
	// Wait for both conversations and the manual before showing “No matches.”
	const loading = !s.titled || s.agents.some((a) => !s.conversations.has(a.id)) || manual.loading;
	// What fits by its name comes first; then the conversations in which the words were said; then
	// what only fits by its description, and last what fits by letters in order.
	const matches = useMemo(() => new Map(s.searchSaid(term).map((m) => [`${m.agent}:${m.session}`, m])), [term, s.said, s.agents]);
	const shown = useMemo(() => {
		if (!term) return all;
		const q = term.toLowerCase();
		const named: Row[] = [];
		const described: Row[] = [];
		const loose: Row[] = [];
		for (const r of all) {
			if (r.label.toLowerCase().includes(q)) named.push(r);
			else if ([r.time, r.about].filter(Boolean).join(" · ").toLowerCase().includes(q)) described.push(r);
			else if (fuzzy(q, r.label) >= 0) loose.push(r);
		}
		// A conversation is listed once. One that fits by its name and also holds the words opens at the words.
		const remaining = new Map(matches);
		const byName = named.map((r) => {
			if (!r.conv) return r;
			const key = `${r.conv.agent}:${r.conv.session}`;
			const m = remaining.get(key);
			if (!m) return r;
			remaining.delete(key);
			return { ...r, about: `${m.who}: ${m.snippet}`, time: ago(m.ts), run: () => void s.openFound(m.agent, m.session, term) };
		});
		const settings: Row[] = search(index, q).slice(0, 8).map((e) => ({ id: `f:${e.id}`, group: "In Settings", label: e.title, about: e.path.join(" › "), run: () => goTo(e.place) }));
		const read: Row[] = (manual.hits?.slice(0, 4) ?? []).map((h) => ({ id: `r:${h.id}`, group: "In the manual", label: h.title, about: h.where.split(" › ").slice(1).join(" › ") || undefined, run: () => s.openManual({ chapter: h.chapter, section: h.section, row: h.row ? h.title : undefined }) }));
		const said: Row[] = [...remaining.values()].map((m) => ({ id: `m:${m.agent}:${m.session}`, group: "In conversations", label: `${agentName(m.agent)} · ${s.titleOf(m.agent, m.session)}`, about: `${m.who}: ${m.snippet}`, time: ago(m.ts), run: () => void s.openFound(m.agent, m.session, term) }));
		const notListed = (r: Row) => !r.conv || !matches.has(`${r.conv.agent}:${r.conv.session}`);
		return [...byName, ...settings, ...read, ...said, ...described.filter(notListed), ...loose.filter(notListed)].slice(0, 80);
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
									<span className="min-w-0 truncate">{r.conv && !s.titleKnown(r.conv.agent, r.conv.session) ? <>{agentName(r.conv.agent)} · <Skeleton className="inline-block h-3 w-24 align-middle" /></> : r.label}</span>
									{r.about ? <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{r.about}</span> : null}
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
