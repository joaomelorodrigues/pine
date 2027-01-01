// The browser of a conversation, a part of the side panel (CodePanel.tsx). It is the browser the agent works in:
// another process, behind pine's guard, without a window. What is shown here is a picture of its
// page that the daemon hands over again and again, and what is done in the picture (a click, the
// wheel, keys, an address) goes back to it through the daemon. Nothing of a web page is loaded
// into this window: the picture is drawn, and its address and title are text.
import { ChevronLeftIcon, ChevronRightIcon, CrosshairIcon, EyeIcon, MapPinIcon, PlusIcon, RotateCwIcon, ShieldIcon, Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTabStrip } from "@/hooks/use-tab-strip";
import { useEffect, useRef, useState } from "react";
import { api, type BrowserState, media } from "./api.ts";
import type { DesignSelection } from "../../src/design.ts";
import { bridge } from "./bridge.ts";
import { BROWSER_AUDIO, store, type Tab, useModel } from "./model.ts";
import { errText, macKeys } from "./text.ts";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Pulse } from "@/components/pulse";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Op = Record<string, unknown> & { do: string };

/** Last known BrowserState per conversation so remounting after LRU eviction never flashes a skeleton. */
const BROWSER_STATE_CACHE = new Map<string, BrowserState>();
const MAX_BROWSER_STATE_CACHE = 24;

function cacheBrowserState(key: string, next: BrowserState): void {
	BROWSER_STATE_CACHE.delete(key);
	BROWSER_STATE_CACHE.set(key, next);
	if (BROWSER_STATE_CACHE.size > MAX_BROWSER_STATE_CACHE) {
		const oldest = BROWSER_STATE_CACHE.keys().next().value;
		if (oldest !== undefined) BROWSER_STATE_CACHE.delete(oldest);
	}
}

/**
 * A key as the browser's own keyboard names it, with what is held down with it; nothing for a key that only types its letter.
 * The key of shortcuts here (⌘ on a Mac, Ctrl elsewhere) goes as the shortcut key of the system the agent's browser runs
 * on (`ControlOrMeta`, which that browser's Playwright resolves), so that select all or undo mean the same with a pine on
 * another machine. The other of the two goes as itself.
 */
function keyOf(e: React.KeyboardEvent): string | undefined {
	const mac = macKeys();
	const held = `${(mac ? e.metaKey : e.ctrlKey) ? "ControlOrMeta+" : ""}${mac && e.ctrlKey ? "Control+" : ""}${!mac && e.metaKey ? "Meta+" : ""}${e.altKey ? "Alt+" : ""}`;
	const named = ["Enter", "Backspace", "Tab", "Escape", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "F5"].includes(e.key);
	if (named) return `${held}${e.shiftKey ? "Shift+" : ""}${e.key}`;
	// A letter or a digit with Cmd or Ctrl: select all, copy inside the page, undo.
	if ((e.metaKey || e.ctrlKey) && /^(Key[A-Z]|Digit[0-9])$/.test(e.code)) return `${held}${e.shiftKey ? "Shift+" : ""}${e.code}`;
	return undefined;
}

export function BrowserView({ tab, active = true }: { tab: Tab; active?: boolean }) {
	useModel(tab);
	useModel(BROWSER_AUDIO);
	const canvas = useRef<HTMLCanvasElement>(null);
	const line = useRef<HTMLInputElement>(null);
	const { agent } = tab;
	const session = tab.viewSession;
	const host = store.service.host;
	const home = store.home;
	const cacheKey = `${host ?? ""}\0${home ?? ""}\0${agent}\0${session}`;
	const [state, setState] = useState<BrowserState | undefined>(() => tab.browserState ?? BROWSER_STATE_CACHE.get(cacheKey));
	const [lookError, setLookError] = useState<string>();
	const [address, setAddress] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [drawn, setDrawn] = useState(false);
	const [inspecting, setInspecting] = useState(false);
	const [inspected, setInspected] = useState<(Omit<DesignSelection, "file"> & { url: string }) | undefined>();
	const [pinNote, setPinNote] = useState("");
	const [inspectBusy, setInspectBusy] = useState(false);
	/** What was done and is not sent yet: typing and the wheel come in bursts, and go as one. */
	const pending = useRef<{ ops: Op[]; timer?: number; recheck?: number; sending: boolean }>({ ops: [], sending: false });
	const prevCacheKey = useRef(cacheKey);
	const inspectSeq = useRef(0);
	/** When the owner last did something in the page: pictures come one right after another for a while after it. */
	const lastAct = useRef(0);
	/** Asks where the browser is now (the look below). */
	const lookNow = useRef<() => void>(undefined);
	/** How many pixels of the picture make one point of the page (2: as sharp as a Retina display draws). */
	const scale = useRef(1);
	scale.current = state?.scale ?? 1;
	/** The app could not lay its own browser over the panel (another machine's pine, or another window owns the tab): pictures, then. */
	const [noPage, setNoPage] = useState<false | "preempted" | "waiting">(false);
	/** The browser is the app's own, and this bridge lays its page over the panel: the page itself is there, not pictures. */
	const inApp = tab.kind !== "peer-chat" && state?.open && state.room && bridge?.browserShow && !noPage && !inspecting ? state.room : undefined;
	const hosted = Boolean(state?.room);
	const roomAudio = tab.kind !== "peer-chat" ? store.browserRoomAudio(state?.room) : undefined;

	const front = state?.tabs[state.current];
	const tabList = useTabStrip(state?.current, true);

	// A late inspection belongs to the page where the owner clicked, not the next page.
	useEffect(() => {
		setInspectBusy(false);
		setInspected(undefined);
		setPinNote("");
		return () => { inspectSeq.current++; };
	}, [inspecting, state?.current, front?.url]);
	useEffect(() => {
		setInspecting(false);
	}, [state?.open, state?.current]);

	// Reset canvas fallback when switching conversation, browser room, or browser tab.
	useEffect(() => {
		setNoPage(false);
	}, [tab.agent, tab.session, state?.room, state?.current]);

	// Re-claim the native browser view when this window regains focus after being preempted, or shortly after a slow tab startup.
	useEffect(() => {
		if (!noPage || !state?.room) return;
		const unsub = bridge?.onFocus?.((focused: boolean) => {
			if (focused) setNoPage(false);
		});
		if (noPage !== "waiting") return unsub;
		const timer = window.setTimeout(() => setNoPage(false), 3000);
		return () => {
			window.clearTimeout(timer);
			unsub?.();
		};
	}, [noPage, state?.room, state?.loading]);
	/** What the empty view offers: the ports of the conversation's running programs, and what the agent opened that is not one of those. */
	const running = state?.open ? [] : tab.programs.flatMap((p) => p.ports.map((port) => ({ port, command: p.command })));
	const ports = new Set(running.map((r) => String(r.port)));
	const visited = state?.open ? [] : (state?.visited ?? []).filter((url) => {
		const local = /^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)\/?$/.exec(url);
		return !local || !ports.has(local[1]);
	});

	const took = (next: BrowserState | undefined) => {
		if (!next) return;
		cacheBrowserState(cacheKey, next);
		setState(next);
		if (next.error) store.flash(next.error, "warn", 6000);
	};

	const hostedRef = useRef(hosted);
	hostedRef.current = hosted;
	const opening = busy || Boolean(tab.browserOpening);
	const openingRef = useRef(opening);
	openingRef.current = opening;
	const inAppRef = useRef(Boolean(inApp));
	inAppRef.current = Boolean(inApp);
	const drawnRef = useRef(drawn);
	drawnRef.current = drawn;

	// Where the browser is: asked while this view is visible, one request at a time, and nudged after tool calls.
	useEffect(() => {
		if (prevCacheKey.current !== cacheKey) {
			prevCacheKey.current = cacheKey;
			setState(tab.browserState ?? BROWSER_STATE_CACHE.get(cacheKey));
			setLookError(undefined);
		}
		if (!active) {
			lookNow.current = undefined;
			return;
		}
		let over = false;
		let inflight = false;
		let again = false;
		let timer: number | undefined;
		const schedule = () => {
			window.clearTimeout(timer);
			// Poll quickly while a link is opening and the native view is not attached yet; once hosted, poll at 700ms.
			const wait = openingRef.current && !inAppRef.current ? 120 : hostedRef.current ? 700 : 1500;
			if (!over) timer = window.setTimeout(look, wait);
		};
		const look = () => {
			if (over) return;
			if (inflight) return void (again = true);
			window.clearTimeout(timer);
			timer = undefined;
			inflight = true;
			again = false;
			void api.browser(agent, session).then(
				(s) => {
					if (over) return;
					cacheBrowserState(cacheKey, s);
					setState(s);
					setLookError(undefined);
				},
				(e) => !over && setLookError(errText(e)),
			).finally(() => {
				inflight = false;
				if (over) return;
				if (again) look();
				else schedule();
			});
		};
		lookNow.current = look;
		look();
		return () => {
			over = true;
			lookNow.current = undefined;
			window.clearTimeout(timer);
		};
	}, [agent, session, cacheKey, active]);

	// Wake the poll right away when a link starts opening while the view is idle.
	useEffect(() => {
		if (active && opening && !inAppRef.current) lookNow.current?.();
	}, [active, opening, tab.browserOpening]);

	// Apply BrowserState directly from showInBrowser when present, otherwise nudge the poll after agent tool calls.
	useEffect(() => {
		if (tab.browserState) {
			cacheBrowserState(cacheKey, tab.browserState);
			setState(tab.browserState);
			setLookError(undefined);
			tab.browserState = undefined;
			return;
		}
		if (active && tab.codeTick) lookNow.current?.();
	}, [tab.codeTick, active, cacheKey]);

	// The picture: one after another while a page is open, each drawn when it is whole.
	// In the owner's own browser the page is a tab there, which they look at and use themselves: nothing of it is drawn
	// or driven from here. (A picture asked for again and again made that tab flash in front of them.)
	const own = state?.own === true;
	const unavailable = state?.available === false;
	const open = state?.open === true && !own;
	useEffect(() => {
		if (!open || inApp) return void setDrawn(false);
		if (!active) return;
		let n = 0;
		let timer: number | undefined;
		const picture = new Image();
		const next = (after: number) => (timer = window.setTimeout(load, after));
		const load = () => {
			if (document.hidden) return next(1000);
			picture.src = media.browser(agent, session, ++n);
		};
		picture.onload = () => {
			const c = canvas.current;
			if (c) {
				if (c.width !== picture.naturalWidth || c.height !== picture.naturalHeight) [c.width, c.height] = [picture.naturalWidth, picture.naturalHeight];
				c.getContext("2d")?.drawImage(picture, 0, 0);
				setDrawn(true);
			}
			// Right after the owner's hand, one picture after another, so that the page is seen answering it.
			next(performance.now() - lastAct.current < 2000 ? 0 : 120);
		};
		picture.onerror = () => next(drawnRef.current ? 700 : 250);
		load();
		return () => {
			window.clearTimeout(timer);
			picture.onload = picture.onerror = null;
			picture.removeAttribute("src");
		};
	}, [open, agent, session, inApp, active]);

	// The page is laid out for the room it has here, so that it is shown point for point: said when the
	// view opens and when the panel is made wider or narrower.
	const room = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = room.current;
		if (!active || !open || inApp || !el) return;
		const fit = () => {
			const box = el.getBoundingClientRect();
			const [w, h] = [Math.round(box.width), Math.round(box.height)];
			const c = canvas.current;
			// (The picture has scale pixels for a point of the room.)
			if (w >= 320 && h >= 240 && c && (Math.round(c.width / scale.current) !== w || Math.round(c.height / scale.current) !== h)) act({ do: "size", w, h }, 250);
		};
		fit();
		const watch = new ResizeObserver(fit);
		watch.observe(el);
		return () => watch.disconnect();
	}, [active, open, inApp]);

	const flush = async () => {
		const p = pending.current;
		window.clearTimeout(p.timer);
		p.timer = undefined;
		if (p.sending || !p.ops.length) return;
		if (store.service.host !== host || store.home !== home || tab.agent !== agent || tab.session !== session) return;
		p.sending = true;
		const ops = p.ops.splice(0);
		try {
			const next = await api.browserInput(agent, session, ops);
			if (!lookNow.current) return;
			took(next);
			// A click or a key may take the page somewhere else after the answer came.
			if (ops.some((op) => !["move", "wheel", "text", "size"].includes(op.do))) {
				window.clearTimeout(p.recheck);
				p.recheck = window.setTimeout(() => lookNow.current?.(), 700);
			}
		} catch (e) {
			store.flash(errText(e), "bad");
		} finally {
			p.sending = false;
			if (p.ops.length) void flush();
		}
	};
	useEffect(() => () => {
		const p = pending.current;
		window.clearTimeout(p.recheck);
		// Finish the owner's input in order, but don't resize or hover after the panel closes.
		p.ops = p.ops.filter((op) => op.do !== "move" && op.do !== "size");
		void flush();
	}, [agent, session, host, home]);
	/** Queue something that was done. `wait`: how long more of the same may still join it. */
	const act = (op: Op, wait = 0) => {
		const p = pending.current;
		// (Not the pointer passing over the page: a picture after another would be taken all the while it rests there.)
		if (op.do !== "size" && op.do !== "move") lastAct.current = performance.now();
		const last = p.ops.at(-1);
		// Letters join the letters before them, the wheel adds up, and of the pointer's way only the end counts.
		// A click or drag already moves the pointer first, so it supersedes a pending hover move.
		if (op.do === "text" && last?.do === "text") last.text = `${last.text}${op.text}`;
		else if (op.do === "wheel" && last?.do === "wheel") [last.dx, last.dy] = [Number(last.dx) + Number(op.dx), Number(last.dy) + Number(op.dy)];
		else if (op.do === "move" && last?.do === "move") [last.x, last.y] = [op.x, op.y];
		else if ((op.do === "click" || op.do === "drag") && last?.do === "move") p.ops[p.ops.length - 1] = op;
		else if (op.do === "size" && last?.do === "size") [last.w, last.h] = [op.w, op.h];
		else p.ops.push(op);
		window.clearTimeout(p.timer);
		if (wait) p.timer = window.setTimeout(() => void flush(), wait);
		else void flush();
	};

	/** A place in the window as a place in the page: the picture is the page, scale pixels for a point, drawn smaller or larger. */
	const at = (e: { clientX: number; clientY: number }) => {
		const c = canvas.current!;
		const box = c.getBoundingClientRect();
		const [w, h] = [c.width / scale.current, c.height / scale.current];
		return { x: Math.round(((e.clientX - box.left) * w) / box.width), y: Math.round(((e.clientY - box.top) * h) / box.height) };
	};
	const down = useRef<{ x: number; y: number }>(undefined);

	const go = async (url: string) => {
		if (!url.trim() || unavailable) return;
		setBusy(true);
		const isDraft = Boolean(tab.draftSetup);
		if (tab.draftSetup) tab.draftSetup.browserUsed = true;
		try {
			const next = await api.browserOpen(agent, session, url.trim(), isDraft);
			if (!lookNow.current) return;
			took(next);
			setAddress(undefined);
			if (next?.open) {
				line.current?.blur();
				if (next.room && bridge?.browserFocus) void bridge.browserFocus().catch(() => {});
				else canvas.current?.focus();
			}
		} catch (e) {
			store.flash(errText(e), "bad");
		}
		setBusy(false);
	};

	const inspectAt = async (pt: { x: number; y: number }) => {
		if (inspectBusy) return;
		const seq = ++inspectSeq.current;
		setInspectBusy(true);
		try {
			const res = await api.browserInspect(agent, session, pt.x, pt.y);
			if (seq !== inspectSeq.current) return;
			if (!res.element) {
				setInspected(undefined);
				store.flash("No element found at that point.", "warn", 2000);
				return;
			}
			const el = res.element;
			setInspected(el);
			await store.updateDesign(tab, {
				selection: {
					source: "browser",
					file: el.url || front?.url || "",
					selector: el.selector,
					tag: el.tag,
					id: el.id,
					classes: el.classes,
					text: el.text,
					html: el.html,
					attrs: el.attrs,
					rect: el.rect,
					styles: el.styles,
				},
			});
		} catch (e) {
			if (seq === inspectSeq.current) store.flash(errText(e), "bad");
		} finally {
			if (seq === inspectSeq.current) setInspectBusy(false);
		}
	};

	const saveBrowserPin = async () => {
		if (!inspected || !pinNote.trim()) return;
		const rect = inspected.rect;
		await store.addDesignPin(tab, {
			source: "browser",
			file: inspected.url || front?.url || "",
			selector: inspected.selector,
			tag: inspected.tag,
			note: pinNote.trim(),
			text: inspected.text,
			html: inspected.html,
			styles: inspected.styles,
			rect,
			x: rect ? Math.round(rect.x + rect.width / 2) : 0,
			y: rect ? Math.round(rect.y + rect.height / 2) : 0,
		});
		setPinNote("");
		store.flash("Pinned browser element to chat.", "good", 1800);
	};

	return (
		<div data-slot="browser" className="flex min-h-0 flex-1 flex-col overflow-hidden text-sm">
			{open && state.tabs.length ? (
				<div className="flex flex-none items-center gap-0.5 border-b border-line-soft px-2 py-1">
					<ScrollArea className="flex min-h-0 min-w-0 flex-initial flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x">
						<ScrollContent className="min-w-fit">
							<Tabs value={state.current} onValueChange={(i) => i !== state.current && act({ do: "tab", index: i as number })}>
								<TabsList ref={tabList} variant="line">
									{state.tabs.map((t, i) => {
										const title = t.title || (t.url === "about:blank" ? "New tab" : t.url);
										const tabAudio = roomAudio?.tabs[i];
										const showAudio = Boolean(state.room && tabAudio && (tabAudio.audible || tabAudio.muted));
										return (
											<div key={i} className="group/tab flex h-full min-w-15 flex-initial basis-44 items-center" title={t.url}>
												<TabsTrigger value={i} className="min-w-0 justify-start">
													<span className="min-w-0 flex-1 truncate text-left">{title}</span>
												</TabsTrigger>
												{showAudio && tabAudio ? (
													<HoverTooltip>
														<TooltipTrigger
															render={
																<Button
																	variant="ghost"
																	size="icon-xs"
																	data-action="mute-tab"
																	data-muted={tabAudio.muted || undefined}
																	aria-label={tabAudio.muted ? `Unmute tab: ${title}` : `Mute tab: ${title}`}
																	aria-pressed={tabAudio.muted}
																	className={cn(tabAudio.muted ? "text-muted-foreground" : "text-info hover:text-info")}
																	onClick={() => void store.setBrowserMuted(state.room!, !tabAudio.muted, i)}
																/>
															}
														>
															{tabAudio.muted ? <VolumeXIcon /> : <Volume2Icon />}
														</TooltipTrigger>
														<TooltipContent>{tabAudio.muted ? "Unmute tab" : "Mute tab"}</TooltipContent>
													</HoverTooltip>
												) : null}
												<Button
													variant="ghost"
													size="icon-xs"
													data-action="closetab"
													aria-label={state.tabs.length > 1 ? `Close tab: ${title}` : "Close the page"}
													className={cn(i !== state.current && "[@media(hover:hover)]:invisible group-hover/tab:visible group-focus-within/tab:visible")}
													onClick={() => act({ do: "closetab", index: i })}
												><XIcon /></Button>
											</div>
										);
									})}
								</TabsList>
							</Tabs>
						</ScrollContent>
					</ScrollArea>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="newtab" aria-label="New tab" onClick={() => (act({ do: "newtab" }), line.current?.focus())} />}><PlusIcon /></TooltipTrigger>
						<TooltipContent>New tab</TooltipContent>
					</HoverTooltip>
				</div>
			) : null}
			<div className="flex flex-none items-center gap-0.5 border-b border-line-soft px-2 py-1.5">
				<ButtonGroup>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" data-action="back" aria-label="Back" disabled={!open} onClick={() => act({ do: "back" })} />}><ChevronLeftIcon /></TooltipTrigger>
						<TooltipContent>Back</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Forward" disabled={!open} onClick={() => act({ do: "forward" })} />}><ChevronRightIcon /></TooltipTrigger>
						<TooltipContent>Forward</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Reload the page" disabled={!open} onClick={() => act({ do: "reload" })} />}><RotateCwIcon /></TooltipTrigger>
						<TooltipContent>Reload the page</TooltipContent>
					</HoverTooltip>
				</ButtonGroup>
				<InputGroup className="min-w-0 flex-1">
					<InputGroupInput
						aria-label="Address"
						data-field="address"
						className="min-w-0"
						spellCheck={false}
						disabled={unavailable}
						placeholder={unavailable ? "This agent has no browser" : "Enter an address, like example.com or localhost:3000"}
						ref={line}
						value={address ?? tab.browserOpening ?? (front?.url === "about:blank" ? "" : (front?.url ?? ""))}
						onChange={(e) => setAddress(e.target.value)}
						onFocus={(e) => e.target.select()}
						onBlur={() => setAddress(undefined)}
						onKeyDown={(e) => {
							if (e.key === "Enter") void go(e.currentTarget.value);
							if (e.key === "Escape") (setAddress(undefined), e.currentTarget.blur());
						}}
					/>
					{opening || state?.loading ? <InputGroupAddon align="inline-end"><Pulse label="Loading" /></InputGroupAddon> : null}
				</InputGroup>
				<HoverTooltip>
					<TooltipTrigger
						render={
							<Button
								variant={inspecting ? "secondary" : "ghost"}
								size="icon-xs"
								data-action="inspect"
								aria-label="Inspect element for agent"
								aria-pressed={inspecting}
								disabled={!open}
								onClick={() => setInspecting((v) => !v)}
							/>
						}
					>
						<CrosshairIcon />
					</TooltipTrigger>
					<TooltipContent>{inspecting ? "Stop inspecting page elements" : "Inspect & point out an element to the agent"}</TooltipContent>
				</HoverTooltip>
			</div>
			{inspecting && open ? (
				<div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line-soft bg-muted/40 px-2.5 py-1.5 text-xs">
					{inspected ? (
						<div className="flex min-w-0 max-w-full items-center gap-1.5">
							<Badge variant="secondary" className="max-w-1/2"><span className="truncate font-mono">&lt;{inspected.tag}&gt;</span></Badge>
							<span className="max-w-44 truncate font-mono text-muted-foreground" title={inspected.selector}>{inspected.selector}</span>
						</div>
					) : null}
					<div className="flex min-w-0 flex-1 basis-64 items-center gap-1.5">
						{inspected ? (
							<>
								<Input
									aria-label="Browser pin note"
									value={pinNote}
									onChange={(e) => setPinNote(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") void saveBrowserPin();
										if (e.key === "Escape") (setInspected(undefined), setPinNote(""));
									}}
									placeholder="Point out what to change…"
									className="min-w-0 flex-1"
								/>
								<Button size="xs" disabled={!pinNote.trim()} onClick={() => void saveBrowserPin()}>
									<MapPinIcon data-icon="inline-start" />
									Pin
								</Button>
							</>
						) : (
							<span className="min-w-0 flex-1 text-muted-foreground">{inspectBusy ? "Inspecting…" : "Click any element on the page to inspect it and point it out to the agent."}</span>
						)}
						<Button variant="ghost" size="xs" onClick={() => setInspecting(false)}>Done</Button>
					</div>
				</div>
			) : null}
			{inApp ? (
				<HostedPage room={inApp} index={state?.current ?? 0} title={front?.title} active={active} refused={(why) => setNoPage(why)} />
			) : open ? (
				<ScrollArea ref={room} className="flex min-h-0 min-w-0 flex-1 flex-col bg-accent *:data-[slot=scroll-area-viewport]:scroll-fade">
					{/* The page keeps its shape: as wide as the panel, and scrolled down to when it is taller than the room. White under
					    it, as a web page is where it says no color of its own. Reached by the keyboard, it shows the stock focus ring. */}
					<ScrollContent>
						<div className="relative">
						<canvas
							ref={canvas}
							tabIndex={0}
							data-drawn={drawn || undefined}
							className={cn("block h-auto w-full bg-white ring-ring ring-inset outline-none focus-visible:ring-1", inspecting ? "cursor-crosshair" : "cursor-default", !drawn && "invisible")}
							title={front?.title}
							onMouseDown={(e) => {
								if (inspecting) {
									e.preventDefault();
									void inspectAt(at(e));
									return;
								}
								e.currentTarget.focus();
								down.current = at(e);
							}}
							onMouseUp={(e) => {
								if (inspecting) return;
								const from = down.current;
								down.current = undefined;
								if (!from) return;
								const to = at(e);
								// The button held down over a way is a drag (a slider, a selection); let go where it went down, a click.
								if (Math.abs(to.x - from.x) + Math.abs(to.y - from.y) > 8) act({ do: "drag", ...from, x2: to.x, y2: to.y });
								else act({ do: "click", ...to, button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left", count: Math.min(3, Math.max(1, e.detail)) });
							}}
							onMouseMove={(e) => !inspecting && !down.current && !pending.current.sending && act({ do: "move", ...at(e) }, 200)}
							onContextMenu={(e) => e.preventDefault()}
							onWheel={(e) => !inspecting && act({ do: "wheel", dx: e.deltaX, dy: e.deltaY }, 60)}
							onPaste={(e) => {
								if (inspecting) return;
								e.preventDefault();
								const text = e.clipboardData.getData("text/plain");
								if (text) act({ do: "text", text });
							}}
							onKeyDown={(e) => {
								if (inspecting) {
									if (e.key === "Escape") (setInspecting(false), setInspected(undefined));
									return;
								}
								// Pasting is the window's own business: what is in the clipboard arrives as text (onPaste).
								if ((e.metaKey || e.ctrlKey) && e.code === "KeyV") return;
								const key = keyOf(e);
								if (key) (e.preventDefault(), act({ do: "key", key }));
								else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) (e.preventDefault(), act({ do: "text", text: e.key }, 90));
							}}
						/>
						{inspecting && inspected?.rect && canvas.current && canvas.current.width > 0 && canvas.current.height > 0 ? (
							<div
								aria-hidden
								className="pointer-events-none absolute border-2 border-primary bg-primary/10"
								style={{
									left: `${(inspected.rect.x / (canvas.current.width / scale.current)) * 100}%`,
									top: `${(inspected.rect.y / (canvas.current.height / scale.current)) * 100}%`,
									width: `${(inspected.rect.width / (canvas.current.width / scale.current)) * 100}%`,
									height: `${(inspected.rect.height / (canvas.current.height / scale.current)) * 100}%`,
								}}
							/>
						) : null}
						</div>
						{drawn ? null : <BrowserSkeleton className="absolute inset-0" />}
					</ScrollContent>
				</ScrollArea>
			) : !state || opening ? (
				lookError && !opening ? <Empty className="min-h-0 justify-center-safe overflow-y-auto"><EmptyHeader><EmptyMedia variant="icon"><EyeIcon /></EmptyMedia><EmptyTitle>Could not reach the browser</EmptyTitle><EmptyDescription>{lookError}</EmptyDescription></EmptyHeader></Empty> : <BrowserSkeleton className="min-h-0 flex-1" />
			) : unavailable ? (
				<Empty data-state="no-browser" className="min-h-0 justify-center-safe overflow-y-auto">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<EyeIcon />
						</EmptyMedia>
						<EmptyTitle>This agent has no browser</EmptyTitle>
						<EmptyDescription>Add the browser tool to this agent in Settings to open and share pages here.</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : own ? (
				<Empty data-state="own-browser" className="min-h-0 justify-center-safe overflow-y-auto">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<EyeIcon />
						</EmptyMedia>
						<EmptyTitle>This conversation works in your own browser</EmptyTitle>
						<EmptyDescription>Its pages are tabs in your browser, in the tab group named pine. Look at them there and use them yourself. To have the agent work in pine's own browser again, tell it so.</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<ScrollArea className="flex min-h-0 flex-1 flex-col">
				<ScrollContent className="flex min-h-full flex-col">
				<Empty data-state="no-page">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<EyeIcon />
						</EmptyMedia>
						<EmptyTitle>No page is open</EmptyTitle>
						<EmptyDescription>This is the browser this conversation's agent uses. Pages the agent opens appear here, and you can click, type and log in on them yourself. To open a page, type an address above.</EmptyDescription>
					</EmptyHeader>
					{/* What the conversation's own programs listen on (the code pane's Running): a server the agent started is one click away. */}
					{running.length ? (
						<EmptyContent data-offer="running">
							<EmptyDescription>Running in this conversation</EmptyDescription>
							{running.map((r) => (
								<HoverTooltip key={r.port}>
									<TooltipTrigger render={<Button variant="link" size="xs" className="max-w-full" disabled={busy} onClick={() => void go(`http://localhost:${r.port}`)} />}><span className="truncate font-mono">localhost:{r.port}</span></TooltipTrigger>
									<TooltipContent>{r.command}</TooltipContent>
								</HoverTooltip>
							))}
						</EmptyContent>
					) : null}
					{visited.length ? (
						<EmptyContent data-offer="visited">
							<EmptyDescription>Opened earlier by the agent</EmptyDescription>
							{/* (An address is text an agent chose: drawn as text, whole in the tooltip, and opened only by this click.) */}
							{visited.map((url) => (
								<HoverTooltip key={url}>
									<TooltipTrigger render={<Button variant="link" size="xs" className="max-w-full" disabled={busy} onClick={() => void go(url)} />}><span className="truncate font-mono">{url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span></TooltipTrigger>
									<TooltipContent>{url}</TooltipContent>
								</HoverTooltip>
							))}
						</EmptyContent>
					) : null}
				</Empty>
				</ScrollContent>
				</ScrollArea>
			)}
			{open ? <div className="flex flex-none items-center gap-1.5 border-t border-line-soft px-2.5 py-1 text-xs text-muted-foreground"><ShieldIcon className="size-3 shrink-0" /><span>The agent's browser, behind pine's guard. The agent sees what you do here the next time it looks.</span></div> : null}
		</div>
	);
}

/** What the app draws itself and lays over everything, the page in its panel among it: a dialog, a sheet, or fullscreen Design/Canvas in a sibling split. */
const COVERS = "[data-slot=dialog-overlay],[data-slot=dialog-content],[data-slot=alert-dialog-overlay],[data-slot=alert-dialog-content],[data-slot=sheet-content],[data-slot=design-panel][data-fullscreen],[data-slot=canvas][data-fullscreen]";
/** What the app draws over a part of the window: a menu, a popover, a toast. Tooltips are excluded so moving from the toolbar into the page never freezes it. */
const OVER = ["popover-content", "dropdown-menu-content", "dropdown-menu-sub-content", "context-menu-content", "context-menu-sub-content", "select-content", "combobox-content", "hover-card-content", "toast-content"].map((s) => `[data-slot=${s}]`).join(",");

/** Whether an HTML fullscreen element (e.g. a `<video>` in chat) covers the window outside the browser panel. */
function fullscreenCovering(el: HTMLElement): boolean {
	const fs = document.fullscreenElement;
	return Boolean(fs && !fs.contains(el));
}

/** Whether an overlay element is actually visible (not animating out or hidden). */
function shownOverlay(o: Element): boolean {
	if (o.closest("[data-ending-style],[data-closed],[data-limited]")) return false;
	const s = getComputedStyle(o);
	return s.visibility !== "hidden" && s.opacity !== "0";
}

/** Whether something of the app's own lies over the place of the page: the page, a window of its own above the app's, would hide it. */
function covered(el: HTMLElement, r: DOMRect): boolean {
	if (fullscreenCovering(el)) return true;
	// A tab dragged over the window or inside the Code pane: where it would land is drawn over the groups, the page's among them.
	if (document.querySelector("[data-slot=dock][data-dropping],[data-slot=code-dock][data-dropping]")) return true;
	for (const o of document.querySelectorAll(COVERS)) if (!o.contains(el) && o.getClientRects().length && shownOverlay(o)) return true;
	for (const o of document.querySelectorAll(OVER)) {
		if (!shownOverlay(o)) continue;
		const b = o.getBoundingClientRect();
		if (b.width && b.height && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) return true;
	}
	return false;
}

interface StillFrame {
	url: string;
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * The agent's browser as the app's own (electron/browser-host.ts): its page is laid over this place by the main
 * process, the page itself with its cursor, its scrolling and its keys. Followed every frame while the panel moves or
 * changes size. While something of the app's own lies over it (a dialog, a menu, a hover preview card), a lossless,
 * pixel-aligned still picture is decoded and painted behind it first, then the native view is hidden in place via
 * `setVisible(false)` so there is no blank frame, pixel jump, or native re-attach flash.
 */
function HostedPage({ room, index, title, active = true, refused }: { room: string; index: number; title?: string; active?: boolean; refused: (why: "preempted" | "waiting") => void }) {
	const place = useRef<HTMLDivElement>(null);
	const [still, setStill] = useState<StillFrame>();
	const [attached, setAttached] = useState(false);
	const identityRef = useRef("");
	const preemptedRef = useRef(false);

	// Detach cleanly only on unmount or when switching to a different browser room/tab — never on temporary tab hides.
	// Uses room-scoped detach (`index = -1`) so an inactive background tab unmounting never detaches another conversation's active browser.
	useEffect(() => {
		const id = `${room}\0${index}`;
		preemptedRef.current = false;
		if (identityRef.current !== id) {
			identityRef.current = id;
			setAttached(false);
			setStill(undefined);
		}
		return () => {
			if (!preemptedRef.current) void bridge!.browserShow!(room, -1, undefined).catch(() => {});
		};
	}, [room, index]);

	useEffect(() => {
		const show = bridge!.browserShow!;
		const hideInPlace = () => void show(room, index, undefined).catch(() => {});
		const detach = () => void show(undefined, 0, undefined).catch(() => {});
		if (!active) {
			setStill(undefined);
			return;
		}
		let over = false;
		let last = "";
		let misses = 0;
		let frame = 0;
		let clearFrame1 = 0;
		let clearFrame2 = 0;
		let stillClearGen = 0;
		let timer: number | undefined;
		const cancelClear = () => {
			stillClearGen++;
			if (clearFrame1) (cancelAnimationFrame(clearFrame1), (clearFrame1 = 0));
			if (clearFrame2) (cancelAnimationFrame(clearFrame2), (clearFrame2 = 0));
		};
		const waitFrame = () =>
			new Promise<void>((resolve) => {
				frame = requestAnimationFrame(() => {
					frame = 0;
					resolve();
				});
			});
		const unsubPreempted = bridge?.onBrowserPreempted?.(() => {
			if (over) return;
			over = true;
			preemptedRef.current = true;
			cancelClear();
			cancelAnimationFrame(frame);
			window.clearTimeout(timer);
			refused("preempted");
		});
		const tick = async () => {
			const el = place.current;
			let wait = 0;
			if (el) {
				const r = el.getBoundingClientRect();
				const snap = (n: number) => Math.round(n * 100) / 100;
				const box = { x: snap(r.left), y: snap(r.top), width: snap(r.width), height: snap(r.height) };
				const fs = fullscreenCovering(el);
				const away = fs || box.width < 1 || box.height < 1 || covered(el, r);
				const now = away ? "away" : `${index} ${box.x} ${box.y} ${box.width} ${box.height}`;
				if (now !== last) {
					const was = last;
					last = now;
					if (away) {
						cancelClear();
						if (!fs && was && was !== "away") {
							const shot = await bridge!.browserPicture?.().catch(() => undefined);
							if (over) return;
							if (shot) {
								const img = new Image();
								img.src = shot.url;
								await img.decode().catch(() => {});
								if (over) return;
								// Re-check after capture + decode: a brief overlay may already have closed.
								const cur = place.current;
								if (cur) {
									const cr = cur.getBoundingClientRect();
									if (cr.width >= 1 && cr.height >= 1 && !covered(cur, cr)) {
										last = "";
										return void (frame = requestAnimationFrame(() => void tick()));
									}
									setStill({
										url: shot.url,
										left: shot.x - cr.left,
										top: shot.y - cr.top,
										width: shot.width,
										height: shot.height,
									});
								}
								// Let React commit and Chromium composite the decoded still behind the live view before hiding it.
								await waitFrame();
								if (over) return;
								await waitFrame();
								if (over) return;
								const cur2 = place.current;
								if (cur2) {
									const cr2 = cur2.getBoundingClientRect();
									if (cr2.width >= 1 && cr2.height >= 1 && !covered(cur2, cr2)) {
										setStill(undefined);
										last = "";
										return void (frame = requestAnimationFrame(() => void tick()));
									}
								}
							}
						}
						if (fs) detach();
						else hideInPlace();
					} else {
						const shown = await show(room, index, box).catch(() => false);
						// Cleanup already hid this page. A second hide could detach its replacement.
						if (over) return;
						if (shown) {
							setAttached(true);
							misses = 0;
							// Keep the still frame underneath for two frames while the native view presents on top.
							cancelClear();
							const gen = stillClearGen;
							clearFrame1 = requestAnimationFrame(() => {
								clearFrame1 = 0;
								clearFrame2 = requestAnimationFrame(() => {
									clearFrame2 = 0;
									if (!over && stillClearGen === gen && last !== "away") setStill(undefined);
								});
							});
						} else {
							// The tab is not there yet (the browser is being moved into the app), or another focused window holds it.
							last = "";
							wait = 80;
							if (++misses > 75) return refused("waiting");
						}
					}
				}
			}
			if (over) return;
			if (wait) timer = window.setTimeout(() => void tick(), wait);
			else frame = requestAnimationFrame(() => void tick());
		};
		// Kick an immediate bounds sync when a split divider resizes or a pane splits/closes.
		const observer = place.current
			? new ResizeObserver(() => {
				if (over) return;
				if (timer !== undefined) {
					window.clearTimeout(timer);
					timer = undefined;
					void tick();
				}
			})
			: undefined;
		if (place.current && observer) observer.observe(place.current);
		void tick();
		return () => {
			over = true;
			observer?.disconnect();
			unsubPreempted?.();
			cancelClear();
			cancelAnimationFrame(frame);
			window.clearTimeout(timer);
			if (!preemptedRef.current) hideInPlace();
		};
	}, [room, index, active]);
	return (
		<div ref={place} data-slot="browser-page" title={title} className="relative min-h-0 flex-1 overflow-hidden bg-background" onMouseDown={() => void bridge?.browserFocus?.().catch(() => {})}>
			{still ? (
				<img
					src={still.url}
					alt=""
					decoding="sync"
					draggable={false}
					className="pointer-events-none absolute block max-w-none select-none"
					style={{ left: still.left, top: still.top, width: still.width, height: still.height }}
				/>
			) : !attached ? <BrowserSkeleton className="absolute inset-0" /> : null}
		</div>
	);
}

/** A page while it loads: a header bar, a title and lines of text, from stock Skeleton blocks. Shown while the browser is looked for and before the first picture. */
export function BrowserSkeleton({ className }: { className?: string }) {
	return (
		<div data-slot="browser-skeleton" className={cn("flex flex-col gap-3 bg-background p-4", className)}>
			<Skeleton className="h-8 w-full" />
			<Skeleton className="mt-2 h-6 w-2/3" />
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-5/6" />
			<Skeleton className="h-4 w-3/4" />
			<Skeleton className="mt-2 h-32 w-full" />
		</div>
	);
}
