import { CheckIcon, GripVerticalIcon, ListFilterIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { reorderGroupByIn } from "../lenses.ts";

type Option<T extends string> = { value: T; label: string };

/** Pointer movement in pixels before a press on a checked row becomes a reorder drag rather than a toggle click. */
const DRAG_THRESHOLD = 4;

type DragState<T extends string> = {
	value: T;
	fromIndex: number;
	toIndex: number;
	dy: number;
	step: number;
};

/** Moves the item at `from` to `to`, keeping other items' relative order. */
function reorderAt<T>(list: readonly T[], from: number, to: number): T[] {
	if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
	const next = [...list];
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved);
	return next;
}

/** Splits `options` into the checked items (in their active priority order) and the unchecked items (in base order). */
function splitChecked<T extends string>(options: Option<T>[], active: readonly T[]): { checked: Option<T>[]; unchecked: Option<T>[] } {
	const byValue = new Map(options.map((o) => [o.value, o]));
	const checked = active.flatMap((v) => {
		const o = byValue.get(v);
		return o ? [o] : [];
	});
	const checkedSet = new Set(checked.map((o) => o.value));
	const unchecked = options.filter((o) => !checkedSet.has(o.value));
	return { checked, unchecked };
}

export type HideRuleItem = {
	pattern: string;
	enabled: boolean;
	count: number;
};

export type HideMenuProps = {
	/** Hide the populated Archive zone at rest while keeping its drag-reveal drop target active. */
	archive?: { hidden: boolean; count: () => number; onChange: (hidden: boolean) => void };
	/** Hide ephemeral `_t...` sessions in the sidebar list. */
	ephemeral?: { hidden: boolean; count: () => number; onChange: (hidden: boolean) => void };
	/** User-defined exclusion rules (plain text substring or `/regex/flags`), evaluated lazily when open. */
	rules: () => HideRuleItem[];
	/** Active custom rule patterns, used for the parent menu line's summary while the submenu is closed. */
	activePatterns: readonly string[];
	onToggleRule: (pattern: string) => void;
	onAddRule: (pattern: string) => boolean;
	onRemoveRule: (pattern: string) => void;
	/** Live validation and match count for the inline draft pattern. */
	preview: (raw: string) => { ok: true; count: number } | { ok: false; error: string };
};

export type ViewMenuItemsProps<G extends string, S extends string, F extends string, L extends string = string, SD extends string = string> = {
	/** The grouping levels offered as checkboxes (excluding "none"), the default first. */
	groups: Option<G>[];
	/** Active group-by level(s), in nesting order. Empty means ungrouped ("None"). */
	group: readonly G[];
	/** Checks or unchecks a group-by level without closing the menu. */
	onToggleGroup: (value: G) => void;
	/** Reorders the active group-by levels (from drag-and-drop or Alt+↑/↓). */
	onReorderGroup: (order: readonly G[]) => void;
	/** What the list can be ordered by (ordered checkboxes, empty = None) and which way (`up` is ascending). Left out where a list has one order. */
	sort?: {
		options: Option<S>[];
		by: readonly S[];
		up: boolean;
		onToggleBy: (value: S) => void;
		onReorderBy: (order: readonly S[]) => void;
		onUp: (up: boolean) => void;
	};
	filters: Option<F>[];
	active: readonly F[];
	/** How many rows each filter keeps, asked when its submenu opens. */
	count: () => Partial<Record<F, number>>;
	onToggle: (value: F) => void;
	/** Global exclusion submenu ("Hide"): Archive, Ephemeral, and inline custom pattern rules. */
	hide?: HideMenuProps;
	/** Ordered inline details shown on sidebar session rows ("Sessions"): checked items appear in priority order. */
	sessions?: {
		options: Option<SD>[];
		active: readonly SD[];
		onToggle: (value: SD) => void;
		onReorder: (order: readonly SD[]) => void;
	};
	/** Sidebar presentation preference (e.g. flush vs tree rail), synced with Settings. */
	layout?: { options: Option<L>[]; value: L; onChange: (value: L) => void };
	/** Master toggle in global ViewMenu ("Only show in zones"): supports tri-state (`true` / `false` / `"mixed"`) and stays open on click. */
	onlyHere?: { label: string; checked: boolean | "mixed"; onChange: (checked: boolean) => void };
	/** Per-zone mode: checked uses global sidebar settings and disables the options above; unchecked enables per-zone overrides. */
	globalDefaults?: { checked: boolean; onChange: (checked: boolean) => void };
	/** Whether nothing was changed: Reset to defaults has something to do when false. */
	atDefault?: boolean;
	onReset?: () => void;
};

type ViewMenuProps<G extends string, S extends string, F extends string, L extends string = string, SD extends string = string> = ViewMenuItemsProps<G, S, F, L, SD> & {
	atDefault: boolean;
	onReset: () => void;
	disabled?: boolean;
};

const labelOf = <T extends string>(options: Option<T>[], value: T) => options.find((o) => o.value === value)?.label ?? value;

/**
 * Shared menu body for both the sidebar toolbar `ViewMenu` and per-zone `⋯` menus: Group by, Sort by, Show,
 * optional Hide submenu (Archive, Ephemeral, and inline pattern rules), optional Sessions submenu (ordered
 * session-row details), Layout, `Only show in zones`, then either `Global defaults` (when `globalDefaults` is
 * provided) or `Reset to defaults`.
 */
export function ViewMenuItems<G extends string, S extends string, F extends string, L extends string = string, SD extends string = string>({ groups, group, onToggleGroup, onReorderGroup, sort, filters, active, count, onToggle, hide, sessions, layout, onlyHere, globalDefaults, atDefault = true, onReset }: ViewMenuItemsProps<G, S, F, L, SD>) {
	const { checked: checkedGroups, unchecked: uncheckedGroups } = splitChecked(groups, group);
	const groupValue = checkedGroups.length ? checkedGroups.map((o) => o.label).join(" › ") : "None";
	const splitSort = sort ? splitChecked(sort.options, sort.by) : undefined;
	const sortValue = splitSort ? (splitSort.checked.length ? splitSort.checked.map((o) => o.label).join(" › ") : "None") : "";
	const splitSessions = sessions ? splitChecked(sessions.options, sessions.active) : undefined;
	const sessionsValue = splitSessions ? (splitSessions.checked.length ? splitSessions.checked.map((o) => o.label).join(" › ") : "None") : "";
	const shown = active.length ? active.map((f) => labelOf(filters, f)).join(", ") : "All";
	const hiddenParts = hide
		? [
				...(hide.archive?.hidden ? ["Archive"] : []),
				...(hide.ephemeral?.hidden ? ["Ephemeral"] : []),
				...hide.activePatterns,
			]
		: [];
	const hiddenValue = hiddenParts.length ? hiddenParts.join(", ") : "None";
	const locked = Boolean(globalDefaults?.checked);
	return (
		<>
			<DropdownMenuGroup>
				<DropdownMenuSub>
					<Line data-view="group" label="Group by" value={groupValue} disabled={locked} />
					<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-fit min-w-44">
						<OrderedCheckItems kind="group" checked={checkedGroups} unchecked={uncheckedGroups} onToggle={onToggleGroup} onReorder={onReorderGroup} />
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{sort && splitSort ? (
					<DropdownMenuSub>
						<Line data-view="sort" label="Sort by" value={sortValue} disabled={locked} />
						<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-fit min-w-44">
							<OrderedCheckItems kind="sort" checked={splitSort.checked} unchecked={splitSort.unchecked} onToggle={sort.onToggleBy} onReorder={sort.onReorderBy} />
							<DropdownMenuSeparator />
							<DropdownMenuRadioGroup value={sort.up ? "up" : "down"} onValueChange={(v) => sort.onUp(v === "up")}>
								<DropdownMenuRadioItem value="down" data-sort-way="down">Descending</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="up" data-sort-way="up">Ascending</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				) : null}
				<DropdownMenuSub>
					<Line data-view="show" label="Show" value={shown} disabled={locked} />
					<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-fit min-w-44">
						<Counted filters={filters} active={active} count={count} onToggle={onToggle} />
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{hide ? (
					<DropdownMenuSub>
						<Line data-view="hide" label="Hide" value={hiddenValue} disabled={locked} />
						<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-68 max-w-(--available-width)">
							<HideSubmenu hide={hide} />
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				) : null}
				{sessions && splitSessions ? (
					<DropdownMenuSub>
						<Line data-view="sessions" label="Sessions" value={sessionsValue} disabled={locked} />
						<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-fit min-w-44">
							<OrderedCheckItems kind="session" checked={splitSessions.checked} unchecked={splitSessions.unchecked} onToggle={sessions.onToggle} onReorder={sessions.onReorder} />
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				) : null}
				{layout ? (
					<DropdownMenuSub>
						<Line data-view="layout" label="Layout" value={labelOf(layout.options, layout.value)} disabled={locked} />
						<DropdownMenuSubContent sideOffset={4} alignOffset={-6} className="w-fit min-w-40">
							<DropdownMenuRadioGroup value={layout.value} onValueChange={(v) => layout.onChange(v as L)}>
								{layout.options.map((o) => <DropdownMenuRadioItem key={o.value} value={o.value} data-sidebar-layout={o.value}>{o.label}</DropdownMenuRadioItem>)}
							</DropdownMenuRadioGroup>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				) : null}
				{onlyHere ? (
					<DropdownMenuCheckboxItem
						closeOnClick={false}
						checked={onlyHere.checked === true}
						aria-checked={onlyHere.checked === "mixed" ? "mixed" : onlyHere.checked}
						data-indeterminate={onlyHere.checked === "mixed" ? "" : undefined}
						onCheckedChange={(checked) => onlyHere.onChange(Boolean(checked))}
						disabled={locked}
						data-view-toggle="only-here"
					>
						{onlyHere.checked === "mixed" ? (
							<span className="pointer-events-none absolute right-2 flex items-center justify-center" data-slot="dropdown-menu-checkbox-item-indicator">
								<MinusIcon />
							</span>
						) : null}
						{onlyHere.label}
					</DropdownMenuCheckboxItem>
				) : null}
			</DropdownMenuGroup>
			<DropdownMenuSeparator />
			<DropdownMenuGroup>
				{globalDefaults ? (
					<DropdownMenuCheckboxItem
						closeOnClick={false}
						checked={globalDefaults.checked}
						onCheckedChange={(checked) => globalDefaults.onChange(Boolean(checked))}
						data-view-toggle="global-defaults"
					>
						Global defaults
					</DropdownMenuCheckboxItem>
				) : (
					<DropdownMenuItem data-view-action="reset" disabled={atDefault} onClick={onReset}>Reset to defaults</DropdownMenuItem>
				)}
			</DropdownMenuGroup>
		</>
	);
}

/**
 * How the side bar's list is shown, in one menu: Group by, Sort by, Show and (where offered) Layout, each a line that
 * says what it is at and opens its choices, then Reset to defaults. Its button is lit while anything in the view is
 * not at its default.
 */
export function ViewMenu<G extends string, S extends string, F extends string, L extends string = string, SD extends string = string>({ disabled = false, ...props }: ViewMenuProps<G, S, F, L, SD>) {
	const { checked: checkedGroups } = splitChecked(props.groups, props.group);
	const groupSummary = checkedGroups.length ? `Grouped by ${checkedGroups.map((o) => o.label.toLowerCase()).join(" then ")}` : "Not grouped";
	const label = `${groupSummary}${props.active.length ? `, ${props.active.length === 1 ? "1 filter" : `${props.active.length} filters`} on` : ""}. Group, sort and filter`;
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger render={<SidebarMenuButton data-slot="view-menu" data-group-by={checkedGroups.length ? checkedGroups.map((o) => o.value).join(",") : "none"} isActive={!props.atDefault} disabled={disabled} className="w-auto min-w-8 flex-none" aria-label={label} />} />}>
					<ListFilterIcon />
					{props.active.length ? <span className="tabular-nums">{props.active.length}</span> : null}
				</TooltipTrigger>
				<TooltipContent side="bottom">Group, sort and filter</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit min-w-56">
				<ViewMenuItems {...props} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * Ordered checkbox rows shared by Group by and Sort by: checked items sit at the top numbered 1, 2, 3, … and can be
 * physically dragged (or moved with Alt+↑/↓) to reorder when two or more are active; unchecked items sit below.
 * Clicking any row toggles it without closing the menu, and unchecking every row leaves the list at "None".
 */
function OrderedCheckItems<T extends string>({
	kind,
	checked,
	unchecked,
	onToggle,
	onReorder,
}: {
	kind: "group" | "sort" | "session";
	checked: Option<T>[];
	unchecked: Option<T>[];
	onToggle: (value: T) => void;
	onReorder: (order: readonly T[]) => void;
}) {
	const [holding, setHolding] = useState<T | undefined>();
	const [drag, setDrag] = useState<DragState<T> | undefined>();
	const itemRefs = useRef(new Map<T, HTMLElement>());
	const suppressClick = useRef(false);
	const stopDrag = useRef<(() => void) | undefined>(undefined);
	const checkedValues = checked.map((o) => o.value);
	const latest = useRef({ checkedValues, onReorder });
	latest.current = { checkedValues, onReorder };

	useEffect(() => () => stopDrag.current?.(), []);

	const canDrag = checked.length > 1;

	const startPointer = (value: T, e: ReactPointerEvent<HTMLElement>) => {
		if (!canDrag || e.button !== 0) return;
		if ((e.target as HTMLElement | null)?.closest("[data-slot=order-box]")) return;
		stopDrag.current?.();
		const targetEl = e.currentTarget;
		const { pointerId, clientX: startX, clientY: startY } = e;
		let active = false;
		let captured = false;
		let snapshot:
			| {
					order: T[];
					fromIndex: number;
					step: number;
					minDy: number;
					maxDy: number;
			  }
			| undefined;
		let currentTo = -1;

		setHolding(value);
		document.body.style.cursor = "grabbing";

		const cleanup = () => {
			if (captured) {
				captured = false;
				try {
					targetEl.releasePointerCapture(pointerId);
				} catch {}
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("blur", onCancel);
			document.body.style.removeProperty("cursor");
			stopDrag.current = undefined;
			setHolding(undefined);
			setDrag(undefined);
		};

		const silenceNextClick = () => {
			suppressClick.current = true;
			setTimeout(() => {
				suppressClick.current = false;
			}, 0);
		};

		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			if (!active) {
				if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
				const order = [...latest.current.checkedValues];
				const fromIndex = order.indexOf(value);
				const rects = order.map((v) => itemRefs.current.get(v)?.getBoundingClientRect());
				if (fromIndex < 0 || rects.some((r) => !r) || rects.length < 2) return;
				const measured = rects as DOMRect[];
				const step = measured[1].top - measured[0].top || measured[fromIndex].height;
				snapshot = {
					order,
					fromIndex,
					step,
					minDy: measured[0].top - measured[fromIndex].top,
					maxDy: measured[measured.length - 1].bottom - measured[fromIndex].bottom,
				};
				currentTo = fromIndex;
				active = true;
				try {
					targetEl.setPointerCapture(pointerId);
					captured = true;
				} catch {}
			}
			if (!snapshot) return;
			ev.preventDefault();
			const dy = Math.max(snapshot.minDy, Math.min(snapshot.maxDy, ev.clientY - startY));
			// Cross halfway to the next slot in either direction, including the two clamped ends.
			const steps = Math.sign(dy) * Math.round(Math.abs(dy) / snapshot.step);
			const toIndex = Math.max(0, Math.min(snapshot.order.length - 1, snapshot.fromIndex + steps));
			currentTo = toIndex;
			setDrag({ value, fromIndex: snapshot.fromIndex, toIndex, dy, step: snapshot.step });
		};

		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			const wasActive = active;
			const snap = snapshot;
			const target = currentTo;
			cleanup();
			if (!wasActive || !snap) return;
			silenceNextClick();
			if (target !== snap.fromIndex) {
				latest.current.onReorder(reorderAt(snap.order, snap.fromIndex, target));
			}
		};

		const onCancel = () => {
			const wasActive = active;
			cleanup();
			if (wasActive) silenceNextClick();
		};

		const onKey = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape" || !active) return;
			ev.preventDefault();
			ev.stopPropagation();
			onCancel();
		};

		stopDrag.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("blur", onCancel);
	};

	const renderItem = (o: Option<T>, isChecked: boolean, index: number) => {
		const draggable = isChecked && canDrag;
		const isHolding = holding === o.value;
		const isDragging = drag?.value === o.value;
		let shiftY = 0;
		let displayIndex = index;
		if (drag && isChecked) {
			if (isDragging) {
				shiftY = drag.dy;
				displayIndex = drag.toIndex;
			} else if (drag.fromIndex < drag.toIndex && index > drag.fromIndex && index <= drag.toIndex) {
				shiftY = -drag.step;
				displayIndex = index - 1;
			} else if (drag.fromIndex > drag.toIndex && index >= drag.toIndex && index < drag.fromIndex) {
				shiftY = drag.step;
				displayIndex = index + 1;
			}
		}
		const itemData =
			kind === "group"
				? { "data-group-by": o.value, "data-group-order": isChecked ? displayIndex + 1 : undefined }
				: kind === "sort"
					? { "data-sort-by": o.value, "data-sort-order": isChecked ? displayIndex + 1 : undefined }
					: { "data-session-detail": o.value, "data-session-order": isChecked ? displayIndex + 1 : undefined };
		return (
			<DropdownMenuItem
				key={o.value}
				ref={(el: HTMLElement | null) => {
					if (el) itemRefs.current.set(o.value, el);
					else itemRefs.current.delete(o.value);
				}}
				role="menuitemcheckbox"
				aria-checked={isChecked}
				closeOnClick={false}
				{...itemData}
				data-checked={isChecked ? "" : undefined}
				data-dragging={isDragging ? "" : undefined}
				style={drag && isChecked ? { transform: `translate3d(0, ${shiftY}px, 0)` } : undefined}
				className={cn(
					"gap-2 px-2.5 py-1.5",
					draggable && "cursor-grab touch-none",
					(isHolding || isDragging) && "cursor-grabbing",
					isDragging && "z-10 bg-popover shadow-sm ring-1 ring-border focus:bg-popover",
					drag && !isDragging && "pointer-events-none",
					drag && isChecked && !isDragging && "motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out",
				)}
				onPointerDown={draggable ? (e) => startPointer(o.value, e) : undefined}
				onDragStart={draggable ? (e) => e.preventDefault() : undefined}
				onClick={(e) => {
					if (suppressClick.current) {
						e.preventDefault();
						return;
					}
					const byKeyboard = e.detail === 0;
					onToggle(o.value);
					if (byKeyboard) {
						requestAnimationFrame(() => itemRefs.current.get(o.value)?.focus());
					}
				}}
				onKeyDown={
					draggable
						? (e) => {
								if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
								const targetIndex = e.key === "ArrowUp" ? index - 1 : index + 1;
								if (targetIndex < 0 || targetIndex >= checkedValues.length) return;
								e.preventDefault();
								e.stopPropagation();
								onReorder(reorderGroupByIn(checkedValues, o.value, checkedValues[targetIndex], e.key === "ArrowUp" ? "before" : "after"));
							}
						: undefined
				}
			>
				<span
					aria-hidden
					data-slot="order-box"
					data-checked={isChecked ? "" : undefined}
					className={cn(
						"flex size-4 shrink-0 items-center justify-center rounded-[4px] border text-xs leading-none font-medium tabular-nums transition-colors",
						holding || drag ? "pointer-events-none" : "cursor-default",
						isChecked ? "border-primary bg-primary text-primary-foreground" : "border-input",
					)}
				>
					{isChecked ? displayIndex + 1 : null}
				</span>
				<span className="flex-1">{o.label}</span>
				{draggable ? <GripVerticalIcon data-slot="drag-handle" aria-hidden className="ml-auto text-muted-foreground" /> : null}
			</DropdownMenuItem>
		);
	};

	return (
		<>
			{checked.length ? <DropdownMenuGroup>{checked.map((o, i) => renderItem(o, true, i))}</DropdownMenuGroup> : null}
			{checked.length && unchecked.length ? <DropdownMenuSeparator /> : null}
			{unchecked.length ? <DropdownMenuGroup>{unchecked.map((o, i) => renderItem(o, false, i))}</DropdownMenuGroup> : null}
		</>
	);
}

/** A line of the menu: what it sets, what that is at, and the way to its choices. */
function Line({ label, value, disabled, ...props }: { label: string; value: string; disabled?: boolean; "data-view": string }) {
	return (
		<DropdownMenuSubTrigger disabled={disabled} {...props}>
			<span className="flex-1">{label}</span>
			<span className="max-w-32 truncate text-muted-foreground">{value}</span>
		</DropdownMenuSubTrigger>
	);
}

/** The filters, drawn only while their submenu is open, so that counting costs nothing while it is closed. */
function Counted<F extends string>({ filters, active, count, onToggle }: { filters: Option<F>[]; active: readonly F[]; count: () => Partial<Record<F, number>>; onToggle: (value: F) => void }) {
	const counts = count();
	return (
		<DropdownMenuGroup>
			{filters.map((o) => (
				<DropdownMenuCheckboxItem key={o.value} data-filter={o.value} checked={active.includes(o.value)} onCheckedChange={() => onToggle(o.value)}>
					{o.label}
					<span className="ml-auto text-muted-foreground tabular-nums">{counts[o.value] ?? 0}</span>
				</DropdownMenuCheckboxItem>
			))}
		</DropdownMenuGroup>
	);
}

/**
 * Unified Hide submenu: built-in Archive / Ephemeral exclusion toggles plus an inline pattern input
 * (`/regex/flags` or plain text) and saved custom rules with 1-click toggle and removal.
 * Rendered only while open so pattern match counts cost nothing while closed.
 */
function HideSubmenu({ hide }: { hide: HideMenuProps }) {
	const [draft, setDraft] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const trimmed = draft.trim();
	const preview = trimmed ? hide.preview(trimmed) : undefined;
	const rules = hide.rules();
	const hasBuiltins = Boolean(hide.archive || hide.ephemeral);

	const submit = () => {
		if (!trimmed || (preview && !preview.ok)) return;
		if (hide.onAddRule(trimmed)) {
			setDraft("");
			requestAnimationFrame(() => inputRef.current?.focus());
		}
	};

	return (
		<>
			{hasBuiltins ? (
				<DropdownMenuGroup>
					{hide.archive ? (
						<DropdownMenuCheckboxItem
							closeOnClick={false}
							checked={hide.archive.hidden}
							onCheckedChange={(checked) => hide.archive!.onChange(Boolean(checked))}
							data-view-toggle="hide-archive"
						>
							Archive
							<span className="ml-auto text-muted-foreground tabular-nums">{hide.archive.count()}</span>
						</DropdownMenuCheckboxItem>
					) : null}
					{hide.ephemeral ? (
						<DropdownMenuCheckboxItem
							closeOnClick={false}
							checked={hide.ephemeral.hidden}
							onCheckedChange={(checked) => hide.ephemeral!.onChange(Boolean(checked))}
							data-view-toggle="hide-ephemeral"
						>
							Ephemeral
							<span className="ml-auto text-muted-foreground tabular-nums">{hide.ephemeral.count()}</span>
						</DropdownMenuCheckboxItem>
					) : null}
				</DropdownMenuGroup>
			) : null}
			{hasBuiltins ? <DropdownMenuSeparator /> : null}
			{/* Inline pattern input: stops menu key/pointer handling so typing, space, and arrows edit text naturally. */}
			<div
				className="p-1"
				data-hide-input=""
				onPointerDown={(e) => e.stopPropagation()}
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						if (draft) {
							e.preventDefault();
							e.stopPropagation();
							setDraft("");
						}
						return;
					}
					e.stopPropagation();
				}}
			>
				<InputGroup className="h-7">
					<InputGroupInput
						ref={inputRef}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								e.stopPropagation();
								submit();
							}
						}}
						placeholder="/pattern/ or text…"
						aria-label="Hide pattern"
						spellCheck={false}
						autoComplete="off"
						className="h-7 font-mono text-xs"
					/>
					<InputGroupAddon align="inline-end">
						<InputGroupButton
							size="icon-xs"
							variant={trimmed && preview?.ok ? "secondary" : "ghost"}
							disabled={!trimmed || (preview !== undefined && !preview.ok)}
							aria-label="Add hide pattern"
							onClick={submit}
						>
							<PlusIcon className="size-3.5" />
						</InputGroupButton>
					</InputGroupAddon>
				</InputGroup>
				{preview ? (
					preview.ok ? (
						<div className="mt-1 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
							<span>{preview.count === 0 ? "No matches" : `Matches ${preview.count} ${preview.count === 1 ? "conversation" : "conversations"}`}</span>
							<span className="font-mono" aria-hidden>↵</span>
						</div>
					) : (
						<div role="alert" className="mt-1 truncate px-1 text-[11px] text-destructive" title={preview.error}>
							{preview.error}
						</div>
					)
				) : null}
			</div>
			{rules.length ? (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuGroup className="max-h-52 overflow-y-auto">
						{rules.map((rule) => (
							<div key={rule.pattern} className="flex items-center gap-0.5" data-hide-rule-row={rule.pattern}>
								<DropdownMenuItem
									role="menuitemcheckbox"
									aria-checked={rule.enabled}
									closeOnClick={false}
									data-hide-rule={rule.pattern}
									data-checked={rule.enabled ? "" : undefined}
									className="min-w-0 flex-1 gap-2 px-2 py-1.5"
									onClick={() => hide.onToggleRule(rule.pattern)}
									onKeyDown={(e) => {
										if (e.key === "Backspace" || e.key === "Delete") {
											e.preventDefault();
											e.stopPropagation();
											hide.onRemoveRule(rule.pattern);
										}
									}}
								>
									<span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
										{rule.enabled ? <CheckIcon className="size-3.5 text-foreground" /> : null}
									</span>
									<span className={cn("min-w-0 flex-1 truncate font-mono text-xs", !rule.enabled && "text-muted-foreground")}>
										{rule.pattern}
									</span>
									<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{rule.count}</span>
								</DropdownMenuItem>
								<button
									type="button"
									aria-label={`Remove ${rule.pattern}`}
									data-hide-rule-remove={rule.pattern}
									onPointerDown={(e) => e.stopPropagation()}
									onClick={(e) => {
										e.stopPropagation();
										hide.onRemoveRule(rule.pattern);
									}}
									className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
								>
									<XIcon className="size-3" />
								</button>
							</div>
						))}
					</DropdownMenuGroup>
				</>
			) : null}
		</>
	);
}
