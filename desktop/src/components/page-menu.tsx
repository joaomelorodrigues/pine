import { Fragment, useEffect, useRef, useState } from "react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { shortcut } from "../text.ts";

/**
 * One entry of a menu. `keys` is its shortcut, shown beside it, written as `shortcut()` takes it ("⌥⌘C"); the menu does
 * not press it. With `items` it opens a submenu of them (one level), and what is picked there is what the menu answers.
 */
export type MenuEntry = { id: string; label: string; enabled?: boolean; separator?: boolean; danger?: boolean; positive?: boolean; warn?: boolean; checked?: boolean; keys?: string; items?: MenuEntry[] };

type Request = { items: MenuEntry[]; at: { x: number; y: number }; anchored: boolean; done: (id?: string) => void };

let at = { x: 0, y: 0 };
let show: ((r: Request) => void) | undefined;

window.addEventListener("pointerdown", (e) => void (at = { x: e.clientX, y: e.clientY }), true);
window.addEventListener(
	"contextmenu",
	(e) => {
		if (e.clientX || e.clientY) {
			at = { x: e.clientX, y: e.clientY };
		} else if (e.target instanceof Element) {
			const r = e.target.getBoundingClientRect();
			at = { x: Math.round(r.left + 8), y: Math.round(r.bottom) };
		}
	},
	true,
);

/**
 * Opens a themed menu at `where` (for a button's menu) or at the last pointer position (for a right click).
 * Always drawn by the page so every menu shares the same spacing, surface, and gray highlight across platforms.
 */
export function contextMenu(items: MenuEntry[], where?: { x: number; y: number }): Promise<string | undefined> {
	if (!show) return Promise.resolve(undefined);
	const open = show;
	return new Promise((done) => open({ items, at: { ...(where ?? at) }, anchored: Boolean(where), done }));
}

export function PageMenus() {
	const [shown, setShown] = useState<Request & { key: number }>();
	useEffect(() => {
		let key = 0;
		show = (r) => setShown((was) => (was?.done(), { ...r, key: ++key }));
		return () => void (show = undefined);
	}, []);
	if (!shown) return null;
	return <PageMenu key={shown.key} items={shown.items} at={shown.at} sideOffset={shown.anchored ? 4 : 2} onDone={shown.done} onGone={() => setShown((was) => (was?.key === shown.key ? undefined : was))} />;
}

/** The entries of such a menu, for one that a button of its own opens (the chat menu). */
export function MenuEntries({ items, onPick }: { items: MenuEntry[]; onPick: (id: string) => void }) {
	const runs = items.reduce<MenuEntry[][]>((all, i) => (i.separator ? all.push([]) : all[all.length - 1].push(i), all), [[]]).filter((run) => run.length);
	const renderRun = (run: MenuEntry[], nested: boolean) => (
		<DropdownMenuGroup>{run.map((i) => entry(i, nested))}</DropdownMenuGroup>
	);
	const label = (i: MenuEntry) => (
		<>
			<span className="min-w-0 wrap-anywhere">{i.label}</span>
			{i.keys ? <DropdownMenuShortcut className="shrink-0 whitespace-nowrap">{shortcut(i.keys)}</DropdownMenuShortcut> : null}
		</>
	);
	const entry = (i: MenuEntry, nested: boolean) =>
		!nested && i.items ? (
			<DropdownMenuSub key={i.id}>
				<DropdownMenuSubTrigger disabled={i.enabled === false}>{label(i)}</DropdownMenuSubTrigger>
				<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-auto max-w-(--available-width) min-w-[min(11rem,var(--available-width))]">
					{i.items.reduce<MenuEntry[][]>((all, x) => (x.separator ? all.push([]) : all[all.length - 1].push(x), all), [[]]).filter((run) => run.length).map((run, n) => (
						<Fragment key={n}>
							{n ? <DropdownMenuSeparator /> : null}
							{renderRun(run, true)}
						</Fragment>
					))}
				</DropdownMenuSubContent>
			</DropdownMenuSub>
		) : typeof i.checked === "boolean" ? (
			<DropdownMenuCheckboxItem key={i.id} checked={i.checked} closeOnClick disabled={i.enabled === false} onClick={() => onPick(i.id)}>
				{label(i)}
			</DropdownMenuCheckboxItem>
		) : (
			<DropdownMenuItem key={i.id} variant={i.danger ? "destructive" : "default"} data-positive={i.positive ? "" : undefined} data-warn={i.warn ? "" : undefined} disabled={i.enabled === false} onClick={() => onPick(i.id)}>
				{label(i)}
			</DropdownMenuItem>
		);
	return runs.map((run, n) => (
		<Fragment key={n}>
			{n ? <DropdownMenuSeparator /> : null}
			{renderRun(run, false)}
		</Fragment>
	));
}

export function PageMenu({ items, at, sideOffset = 4, onDone, onGone }: { items: MenuEntry[]; at: { x: number; y: number }; sideOffset?: number; onDone: (id?: string) => void; onGone?: () => void }) {
	const [open, setOpen] = useState(true);
	const [back] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
	const ended = useRef(false);
	// Where the keyboard goes when the menu is gone. Dismissed, back to where it was, once the menu has closed. With an
	// item picked, back there at once and never later: what was picked may open a field of its own (a name to type, a
	// dialog), and a focus handed back after that would take the keyboard away from it.
	const [handBack, setHandBack] = useState(true);
	const end = (id?: string) => {
		if (ended.current) return;
		ended.current = true;
		if (id) {
			setHandBack(false);
			back?.focus({ preventScroll: true });
		}
		setOpen(false);
		onDone(id);
	};
	return (
		<DropdownMenu open={open} onOpenChange={(now) => now || queueMicrotask(() => end())} onOpenChangeComplete={(now) => now || onGone?.()}>
			<DropdownMenuTrigger render={<button type="button" tabIndex={-1} aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />} />
			<DropdownMenuContent sideOffset={sideOffset} className="w-auto max-w-(--available-width) min-w-[min(12rem,var(--available-width))]" finalFocus={handBack && back ? { current: back } : false}>
				<MenuEntries items={items} onPick={end} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
