// The owner's terminals beside a conversation (electron/terminal.ts): xterm.js draws each tab, the
// main process runs its shell. Each shell starts in the conversation's folder, or in its agent's
// workspace, and goes on while the app runs: closing the panel or drawing it again only hands back
// what it printed. Multiple tabs per conversation share the Browser tab-strip pattern.
// A code block that the owner runs from an answer (its Run button, markdown.tsx) waits in `tab.runs`
// until the active shell is there; the main process types it, follows it to its end and says how it
// went, which the conversation is told (`onTermRun` in model.ts).
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as Xterm, type ITheme } from "@xterm/xterm";
import { PlusIcon, RotateCwIcon, SquareTerminalIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { HoverTooltip } from "@/components/hover-tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTabStrip } from "@/hooks/use-tab-strip";
import { cn } from "@/lib/utils";
import { bridge } from "./bridge.ts";
import { PanelValue, SUB } from "./CodePanel.tsx";
import { store, type Tab, useModel } from "./model.ts";
import { errText, macKeys, tilde } from "./text.ts";

type TerminalTab = { id: string; num: number; title?: string };
type PaneState = { cwd?: string; ended?: number; error?: string };

/** A color of the page's tokens, as xterm.js takes it: the browser says what any CSS color is in sRGB. */
function resolved(ctx: CanvasRenderingContext2D | null, css: string, fallback: string): string {
	if (!ctx || !css.trim()) return fallback;
	ctx.fillStyle = fallback;
	ctx.fillStyle = css.trim();
	ctx.fillRect(0, 0, 1, 1);
	const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
	return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

/** The terminal's colors: the theme's (`--term-*`, set with the rest of the theme in theme.ts). */
function theme(): ITheme {
	const style = getComputedStyle(document.documentElement);
	const swatch = document.createElement("canvas");
	swatch.width = swatch.height = 1;
	const ctx = swatch.getContext("2d", { willReadFrequently: true });
	if (ctx) ctx.globalCompositeOperation = "copy";
	const token = (name: string, fallback: string) => resolved(ctx, style.getPropertyValue(name), fallback);
	const colors: Record<string, string> = {};
	ANSI.forEach((name, i) => {
		colors[name] = token(`--term-${i}`, "#808080");
		colors[`bright${name[0].toUpperCase()}${name.slice(1)}`] = token(`--term-${i + 8}`, colors[name]);
	});
	return {
		...colors,
		background: "rgba(0, 0, 0, 0)",
		foreground: token("--term-fg", token("--foreground", "#d4e0ec")),
		cursor: token("--term-cursor", token("--code-cursor", "#d4e0ec")),
		cursorAccent: token("--term-bg", token("--background", "#1b1e28")),
		selectionBackground: token("--term-select", "rgba(113, 124, 180, 0.3)"),
	};
}

function defaultTabs(key: string): { tabs: TerminalTab[]; active: string; next: number } {
	const id = `${key}:1`;
	return { tabs: [{ id, num: 1 }], active: id, next: 2 };
}

function hydrateTabs(key: string, existing: Array<{ id: string; cwd: string }>): { tabs: TerminalTab[]; active: string; next: number } {
	if (!existing.length) return defaultTabs(key);
	let max = 0;
	const used = new Set<number>();
	const parsed = existing.map((entry, i) => {
		const m = /:(\d+)$/.exec(entry.id);
		const raw = m ? Number(m[1]) : i + 1;
		const num = raw > 0 && !used.has(raw) ? raw : max + 1;
		used.add(num);
		if (num > max) max = num;
		return { id: entry.id, num };
	});
	parsed.sort((a, b) => a.num - b.num);
	return { tabs: parsed, active: parsed[0].id, next: max + 1 };
}

/** A terminal while its shell starts: a few short lines, from stock Skeleton blocks. */
export function TerminalSkeleton({ className }: { className?: string }) {
	return (
		<div data-slot="terminal-skeleton" className={cn("flex flex-col gap-2 bg-background px-2.5 py-2", className)}>
			<Skeleton className="h-3.5 w-1/2" />
			<Skeleton className="h-3.5 w-1/3" />
			<Skeleton className="h-3.5 w-2/5" />
		</div>
	);
}

interface TerminalPaneProps {
	id: string;
	tab: Tab;
	active: boolean;
	round: number;
	onState: (id: string, state: PaneState) => void;
	onTitle: (id: string, title: string) => void;
	onRestart: (id: string) => void;
}

/** One xterm.js instance for a single terminal tab; kept mounted while hidden so switching tabs is instant. */
function TerminalPane({ id, tab, active, round, onState, onTitle, onRestart }: TerminalPaneProps) {
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Xterm>(undefined);
	const fitRef = useRef<FitAddon>(undefined);
	const activeRef = useRef(active);
	activeRef.current = active;
	const openRef = useRef(false);
	const errorRef = useRef(false);
	const endedRef = useRef(false);
	const drainRef = useRef<() => void>(undefined);
	const onStateRef = useRef(onState);
	onStateRef.current = onState;
	const onTitleRef = useRef(onTitle);
	onTitleRef.current = onTitle;
	const stateRef = useRef<PaneState>({});
	const [state, setState] = useState<PaneState>({});

	useEffect(() => {
		const container = host.current;
		if (!container) return;
		const setPane = (next: PaneState) => {
			stateRef.current = next;
			setState(next);
			onStateRef.current(id, next);
		};
		const xterm = new Xterm({
			fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono") || "monospace",
			fontSize: 14,
			lineHeight: 1.35,
			cursorBlink: true,
			allowTransparency: true,
			allowProposedApi: false,
			scrollback: 5000,
			theme: theme(),
			macOptionIsMeta: true,
		});
		const fit = new FitAddon();
		xterm.loadAddon(fit);
		xterm.open(container);
		if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit();
		term.current = xterm;
		fitRef.current = fit;
		let gone = false;
		let replaying = false;
		openRef.current = false;
		errorRef.current = false;
		endedRef.current = false;
		setPane({});
		// Off a Mac the app's shortcuts are Ctrl chords, as the shell's own keys are (Ctrl-W, Ctrl-K, Ctrl-R...): while the
		// terminal has the keyboard, the main process leaves those to the shell (`shellKeeps` in electron/terminal.ts).
		// Copying and pasting are Ctrl+Shift+C and Ctrl+Shift+V there, as in the system's own terminals.
		const keyboard = (has: boolean) => bridge.termFocus?.(has);
		const focused = () => keyboard(true);
		const blurred = () => keyboard(false);
		xterm.textarea?.addEventListener("focus", focused);
		xterm.textarea?.addEventListener("blur", blurred);
		if (!macKeys()) {
			xterm.attachCustomKeyEventHandler((e) => {
				if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return true;
				if (e.code === "KeyC") {
					if (xterm.hasSelection()) void navigator.clipboard.writeText(xterm.getSelection());
					e.preventDefault();
					return false;
				}
				// The browser pastes it as plain text into the terminal's input, which xterm.js takes as a paste.
				return e.code !== "KeyV";
			});
		}
		// Replaying buffered output (`r.kept`) re-runs any OSC 10/11/12, DSR, or DA queries in it; drop xterm's
		// replies until the replay has been parsed so they are not typed into the live prompt.
		const typed = xterm.onData((data) => {
			if (!replaying) void bridge.termWrite(id, data);
		});
		const sized = xterm.onResize(({ cols, rows }) => void bridge.termResize(id, cols, rows));
		const titled = xterm.onTitleChange((next) => onTitleRef.current(id, next.trim()));
		const stopData = bridge.onTermData((which: string, data: string) => which === id && xterm.write(data));
		const stopExit = bridge.onTermExit((which: string, code: number) => {
			if (which !== id) return;
			endedRef.current = true;
			setPane({ ...stateRef.current, ended: code });
		});
		const resize = new ResizeObserver(() => {
			if (!activeRef.current || container.clientWidth === 0 || container.clientHeight === 0) return;
			try {
				fit.fit();
			} catch {
				// not laid out yet
			}
		});
		resize.observe(container);
		const recolor = () => (xterm.options.theme = theme());
		// A new theme (Settings > General) sets the root element's variables (its style attribute).
		const restyled = new MutationObserver(recolor);
		restyled.observe(document.documentElement, { attributeFilter: ["class", "style"] });
		// Code the owner ran from an answer, once the active shell is there. The main process types it and follows it to its end.
		const drain = () => {
			if (!openRef.current || gone || !activeRef.current || endedRef.current || errorRef.current) return;
			for (const code of tab.runs.splice(0)) void bridge.termRun(id, code).catch((e) => store.flash(errText(e), "warn", 8000));
		};
		drainRef.current = drain;
		bridge
			.termOpen(id, tab.folder ?? tab.workspace, xterm.cols, xterm.rows)
			.then((r) => {
				if (gone) return;
				const ready = () => {
					replaying = false;
					if (gone) return;
					openRef.current = true;
					setPane({ ...stateRef.current, cwd: r.cwd });
					drain();
					if (activeRef.current) xterm.focus();
				};
				if (r.kept) {
					replaying = true;
					xterm.write(r.kept, ready);
				} else {
					ready();
				}
			})
			.catch((e) => {
				if (gone) return;
				errorRef.current = true;
				setPane({ error: errText(e) });
			});
		const runs = tab.subscribe(drain);
		return () => {
			gone = true;
			drainRef.current = undefined;
			runs();
			typed.dispose();
			sized.dispose();
			titled.dispose();
			stopData();
			stopExit();
			resize.disconnect();
			restyled.disconnect();
			xterm.textarea?.removeEventListener("focus", focused);
			xterm.textarea?.removeEventListener("blur", blurred);
			if (xterm.textarea === document.activeElement) keyboard(false);
			xterm.dispose();
			term.current = undefined;
			fitRef.current = undefined;
		};
	}, [id, round]);

	useEffect(() => {
		const xterm = term.current;
		if (!xterm) return;
		if (!active) {
			if (xterm.textarea && document.activeElement === xterm.textarea) {
				xterm.textarea.blur();
				bridge.termFocus?.(false);
			}
			return;
		}
		const frame = requestAnimationFrame(() => {
			const container = host.current;
			if (container && container.clientWidth > 0 && container.clientHeight > 0) {
				try {
					fitRef.current?.fit();
				} catch {
					// not laid out yet
				}
			}
			if (openRef.current && !errorRef.current) xterm.focus();
			drainRef.current?.();
		});
		return () => cancelAnimationFrame(frame);
	}, [active]);

	return (
		<div
			data-slot="terminal-pane"
			data-terminal-id={id}
			className={cn("relative flex min-h-0 flex-1 flex-col px-2.5 py-2", !active && "hidden")}
			onClick={() => !state.error && term.current?.focus()}
		>
			<div ref={host} data-slot="terminal" className={cn("min-h-0 flex-1", (!state.cwd || state.error) && "opacity-0")} />
			{state.error ? (
				<div className="absolute inset-0 flex overflow-auto bg-background">
					<Empty className="my-auto">
						<EmptyHeader>
							<EmptyMedia variant="icon"><SquareTerminalIcon /></EmptyMedia>
							<EmptyTitle>Could not start the terminal</EmptyTitle>
							<EmptyDescription>{state.error}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				</div>
			) : (
				<>
					{/* xterm.js needs its host laid out from the start, and focusable (opacity, not visibility): the skeleton lies over it while the shell starts. */}
					{state.cwd ? null : <TerminalSkeleton className="absolute inset-0" />}
					{state.ended !== undefined ? (
						<div className="flex flex-none items-center justify-center gap-2 py-1.5 text-xs text-muted-foreground">
							The shell ended.
							<Button variant="outline" size="xs" onClick={() => onRestart(id)}>Restart</Button>
						</div>
					) : null}
				</>
			)}
		</div>
	);
}

/** The terminals of the conversation in `tab`. */
export function TerminalView({ tab }: { tab: Tab }) {
	useModel(tab);
	// Hydrate immediately when tab state already exists or the bridge has no termList (stories, preview).
	if (!tab.terminalTabs?.length && !bridge.termList) {
		const init = defaultTabs(tab.key);
		tab.terminalTabs = init.tabs;
		tab.terminalActive = init.active;
		tab.terminalNext = init.next;
	}
	const [ready, setReady] = useState(() => Boolean(tab.terminalTabs?.length));
	const [mounted, setMounted] = useState<string[]>(() => (tab.terminalActive ? [tab.terminalActive] : []));
	const [rounds, setRounds] = useState<Record<string, number>>({});
	const [paneStates, setPaneStates] = useState<Record<string, PaneState>>({});

	const tabs = tab.terminalTabs ?? [];
	const activeId = (tab.terminalActive && tabs.some((t) => t.id === tab.terminalActive) ? tab.terminalActive : tabs[0]?.id) ?? undefined;
	const tabList = useTabStrip(activeId, true);

	useEffect(() => {
		if (tab.terminalTabs?.length) {
			if (!ready) setReady(true);
			return;
		}
		let gone = false;
		const finish = (init: { tabs: TerminalTab[]; active: string; next: number }) => {
			if (gone) return;
			if (!tab.terminalTabs?.length) {
				tab.terminalTabs = init.tabs;
				tab.terminalActive = init.active;
				tab.terminalNext = init.next;
			}
			const front = tab.terminalActive ?? tab.terminalTabs[0]?.id;
			if (front) setMounted((prev) => (prev.includes(front) ? prev : [...prev, front]));
			setReady(true);
			tab.touch();
		};
		if (bridge.termList) {
			void Promise.resolve(bridge.termList(tab.key))
				.then((list) => finish(Array.isArray(list) ? hydrateTabs(tab.key, list) : defaultTabs(tab.key)))
				.catch(() => finish(defaultTabs(tab.key)));
		} else {
			finish(defaultTabs(tab.key));
		}
		return () => {
			gone = true;
		};
	}, [tab]);

	useEffect(() => {
		if (!activeId) return;
		setMounted((prev) => (prev.includes(activeId) ? prev : [...prev, activeId]));
	}, [activeId]);

	const selectTab = useCallback(
		(id: string) => {
			if (id === tab.terminalActive) return;
			tab.terminalActive = id;
			setMounted((prev) => (prev.includes(id) ? prev : [...prev, id]));
			tab.touch();
		},
		[tab],
	);

	const newTab = useCallback(() => {
		const list = tab.terminalTabs ? [...tab.terminalTabs] : [];
		const num = tab.terminalNext++;
		const id = `${tab.key}:${num}`;
		list.push({ id, num });
		tab.terminalTabs = list;
		tab.terminalActive = id;
		setMounted((prev) => (prev.includes(id) ? prev : [...prev, id]));
		tab.touch();
	}, [tab]);

	const closeTab = useCallback(
		async (id: string) => {
			const list = tab.terminalTabs ?? [];
			if (list.length <= 1) return;
			const idx = list.findIndex((t) => t.id === id);
			if (idx < 0) return;
			const nextList = list.filter((t) => t.id !== id);
			tab.terminalTabs = nextList;
			if (tab.terminalActive === id) tab.terminalActive = nextList[Math.min(idx, nextList.length - 1)].id;
			setMounted((prev) => prev.filter((item) => item !== id));
			setPaneStates((prev) => {
				if (!(id in prev)) return prev;
				const next = { ...prev };
				delete next[id];
				return next;
			});
			setRounds((prev) => {
				if (!(id in prev)) return prev;
				const next = { ...prev };
				delete next[id];
				return next;
			});
			tab.touch();
			try {
				await bridge.termClose(id);
			} catch (e) {
				store.flash(errText(e), "bad");
			}
		},
		[tab],
	);

	const restart = useCallback(
		async (id: string) => {
			try {
				await bridge.termClose(id);
				const entry = tab.terminalTabs?.find((t) => t.id === id);
				if (entry && entry.title) {
					entry.title = undefined;
					tab.touch();
				}
				setRounds((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
			} catch (e) {
				store.flash(errText(e), "bad");
			}
		},
		[tab],
	);

	const handlePaneState = useCallback((id: string, next: PaneState) => {
		setPaneStates((prev) => ({ ...prev, [id]: next }));
	}, []);

	const handlePaneTitle = useCallback(
		(id: string, title: string) => {
			const entry = tab.terminalTabs?.find((t) => t.id === id);
			if (!entry) return;
			const normalized = title || undefined;
			if (entry.title === normalized) return;
			entry.title = normalized;
			tab.touch();
		},
		[tab],
	);

	// If a Run-button command arrives while the active shell has already ended, open a fresh tab
	// so the command runs immediately without discarding the ended shell's output.
	useEffect(() => {
		if (!ready || !tab.runs.length || !activeId) return;
		if (paneStates[activeId]?.ended !== undefined) newTab();
	}, [ready, tab.runs.length, activeId, paneStates, newTab]);

	const activeState = (activeId ? paneStates[activeId] : undefined) ?? {};

	return (
		<div data-slot="terminal-view" className="flex min-h-0 flex-1 flex-col overflow-hidden text-sm">
			{tabs.length ? (
				<div className="flex flex-none items-center gap-0.5 border-b border-line-soft px-2 pt-1">
					{/* The row scrolls sideways only. The padding is the room for the line under the tab in front, which stock draws
					    below the list: without it the row is taller than its room, and a vertical bar shows with nothing to scroll. */}
					<ScrollArea className="flex min-h-0 min-w-0 flex-initial flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x">
						<ScrollContent className="min-w-fit pb-1.5">
							<Tabs value={activeId ?? ""} onValueChange={(next) => next && selectTab(String(next))}>
								<TabsList ref={tabList} variant="line">
									{tabs.map((t) => {
										const label = t.title || `Terminal ${t.num}`;
										const pState = paneStates[t.id];
										const tip = pState?.cwd ? `${label} — ${tilde(pState.cwd)}` : label;
										const isActive = t.id === activeId;
										return (
											<div
												key={t.id}
												className="group/tab flex h-full min-w-15 flex-initial basis-44 items-center"
												title={pState?.ended !== undefined ? `${tip} (ended)` : tip}
												onAuxClick={(e) => {
													if (e.button === 1 && tabs.length > 1) {
														e.preventDefault();
														void closeTab(t.id);
													}
												}}
											>
												<TabsTrigger value={t.id} className="min-w-0 justify-start">
													<span className="min-w-0 flex-1 truncate text-left">{label}</span>
												</TabsTrigger>
												{tabs.length > 1 ? (
													<Button
														variant="ghost"
														size="icon-xs"
														data-action="closetab"
														aria-label={`Close terminal: ${label}`}
														className={cn(!isActive && "[@media(hover:hover)]:invisible group-hover/tab:visible group-focus-within/tab:visible")}
														onClick={() => void closeTab(t.id)}
													>
														<XIcon />
													</Button>
												) : null}
											</div>
										);
									})}
								</TabsList>
							</Tabs>
						</ScrollContent>
					</ScrollArea>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="newtab" aria-label="New terminal" onClick={newTab} />}><PlusIcon /></TooltipTrigger>
						<TooltipContent>New terminal</TooltipContent>
					</HoverTooltip>
				</div>
			) : null}
			<div className={SUB}>
				<SquareTerminalIcon className="size-3.5 flex-none" aria-hidden />
				<div data-slot="terminal-cwd" data-state={activeState.error ? "failed" : activeState.ended !== undefined ? "ended" : activeState.cwd ? "ready" : "starting"} className="flex min-w-0 flex-1 items-center gap-1.5">
					{activeState.error ? "Failed to start" : activeState.cwd ? (
						<PanelValue value={activeState.cwd}><span className="truncate font-mono">{tilde(activeState.cwd)}</span></PanelValue>
					) : activeState.ended === undefined ? "Starting…" : null}
					{activeState.ended !== undefined ? <span className="shrink-0 tabular-nums">{activeState.cwd ? "· " : ""}ended ({activeState.ended})</span> : null}
				</div>
				<HoverTooltip>
					<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Restart the shell" disabled={!activeId} onClick={() => activeId && void restart(activeId)}><RotateCwIcon /></Button>} />
					<TooltipContent>Restart the shell</TooltipContent>
				</HoverTooltip>
			</div>
			{ready ? (
				tabs
					.filter((t) => mounted.includes(t.id))
					.map((t) => (
						<TerminalPane
							key={t.id}
							id={t.id}
							tab={tab}
							active={t.id === activeId}
							round={rounds[t.id] ?? 0}
							onState={handlePaneState}
							onTitle={handlePaneTitle}
							onRestart={(id) => void restart(id)}
						/>
					))
			) : (
				<div className="relative flex min-h-0 flex-1 flex-col px-2.5 py-2">
					<TerminalSkeleton className="absolute inset-0" />
				</div>
			)}
		</div>
	);
}
