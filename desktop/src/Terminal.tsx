// The owner's terminal beside a conversation (electron/terminal.ts): xterm.js draws it, the main
// process runs the shell. It starts in the conversation's folder, or in its agent's workspace, and
// goes on while the app runs: closing the panel or drawing it again only hands back what it printed.
// A code block that the owner runs from an answer (its Run button, markdown.tsx) waits in `tab.runs`
// until the shell is there; the main process types it, follows it to its end and says how it went,
// which the conversation is told (`onTermRun` in model.ts).
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as Xterm, type ITheme } from "@xterm/xterm";
import { RotateCwIcon, SquareTerminalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { bridge } from "./bridge.ts";
import { PanelValue, SUB } from "./CodePanel.tsx";
import { store, type Tab, useModel } from "./model.ts";
import { errText, macKeys, tilde } from "./text.ts";
import { cn } from "@/lib/utils";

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

/** The terminal of the conversation in `tab`. */
export function TerminalView({ tab }: { tab: Tab }) {
	useModel(tab);
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Xterm>(undefined);
	// A new shell after the last one ended, or after Restart: drawn again from nothing.
	const [round, setRound] = useState(0);
	const [state, setState] = useState<{ cwd?: string; ended?: number; error?: string }>({});
	const id = tab.key;

	useEffect(() => {
		const container = host.current;
		if (!container) return;
		const xterm = new Xterm({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono") || "monospace", fontSize: 14, lineHeight: 1.35, cursorBlink: true, allowTransparency: true, allowProposedApi: false, scrollback: 5000, theme: theme(), macOptionIsMeta: true });
		const fit = new FitAddon();
		xterm.loadAddon(fit);
		xterm.open(container);
		fit.fit();
		term.current = xterm;
		let gone = false;
		let open = false;
		let replaying = false;
		setState({});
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
		const stopData = bridge.onTermData((which: string, data: string) => which === id && xterm.write(data));
		const stopExit = bridge.onTermExit((which: string, code: number) => which === id && setState((s) => ({ ...s, ended: code })));
		const resize = new ResizeObserver(() => {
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
		bridge
			.termOpen(id, tab.folder ?? tab.workspace, xterm.cols, xterm.rows)
			.then((r) => {
				if (gone) return;
				const ready = () => {
					replaying = false;
					if (gone) return;
					open = true;
					setState((s) => ({ ...s, cwd: r.cwd }));
					drain();
					xterm.focus();
				};
				if (r.kept) {
					replaying = true;
					xterm.write(r.kept, ready);
				} else {
					ready();
				}
			})
			.catch((e) => !gone && setState({ error: errText(e) }));
		// Code the owner ran from an answer, once the shell is there. The main process types it and follows it to its end.
		const drain = () => {
			if (!open || gone) return;
			for (const code of tab.runs.splice(0)) void bridge.termRun(id, code).catch((e) => store.flash(errText(e), "warn", 8000));
		};
		const runs = tab.subscribe(drain);
		return () => {
			gone = true;
			runs();
			typed.dispose();
			sized.dispose();
			stopData();
			stopExit();
			resize.disconnect();
			restyled.disconnect();
			xterm.textarea?.removeEventListener("focus", focused);
			xterm.textarea?.removeEventListener("blur", blurred);
			if (xterm.textarea === document.activeElement) keyboard(false);
			xterm.dispose();
			term.current = undefined;
		};
	}, [id, round]);

	const restart = async () => {
		try {
			await bridge.termClose(id);
			setRound((n) => n + 1);
		} catch (e) {
			store.flash(errText(e), "bad");
		}
	};

	return (
		<>
			<div className={SUB}>
				<SquareTerminalIcon className="size-3.5 flex-none" aria-hidden />
				<div data-slot="terminal-cwd" data-state={state.error ? "failed" : state.ended !== undefined ? "ended" : state.cwd ? "ready" : "starting"} className="flex min-w-0 flex-1 items-center gap-1.5">
					{state.error ? "Failed to start" : state.cwd ? (
						<PanelValue value={state.cwd}><span className="truncate font-mono">{tilde(state.cwd)}</span></PanelValue>
					) : state.ended === undefined ? "Starting…" : null}
					{state.ended !== undefined ? <span className="shrink-0 tabular-nums">{state.cwd ? "· " : ""}ended ({state.ended})</span> : null}
				</div>
				<HoverTooltip>
					<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Restart the shell" onClick={() => void restart()}><RotateCwIcon /></Button>} />
					<TooltipContent>Restart the shell</TooltipContent>
				</HoverTooltip>
			</div>
			<div className="relative flex min-h-0 flex-1 flex-col px-2.5 py-2" onClick={() => !state.error && term.current?.focus()}>
				<div ref={host} data-slot="terminal" className={cn("min-h-0 flex-1", (!state.cwd || state.error) && "opacity-0")} />
				{state.error ? (
					<div className="absolute inset-0 flex overflow-auto bg-background">
						<Empty className="my-auto"><EmptyHeader><EmptyMedia variant="icon"><SquareTerminalIcon /></EmptyMedia><EmptyTitle>Could not start the terminal</EmptyTitle><EmptyDescription>{state.error}</EmptyDescription></EmptyHeader></Empty>
					</div>
				) : (
					<>
						{/* xterm.js needs its host laid out from the start, and focusable (opacity, not visibility): the skeleton lies over it while the shell starts. */}
						{state.cwd ? null : <TerminalSkeleton className="absolute inset-0" />}
						{state.ended !== undefined ? (
							<div className="flex flex-none items-center justify-center gap-2 py-1.5 text-xs text-muted-foreground">
								The shell ended.
								<Button variant="outline" size="xs" onClick={() => void restart()}>Restart</Button>
							</div>
						) : null}
					</>
				)}
			</div>
		</>
	);
}
