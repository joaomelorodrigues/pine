// Pure split-tree helpers for the Code pane, built on top of `dock.ts`.
// Every tool tab (`CodeTabName`) appears at most once across the entire Code pane tree so live tools
// such as Browser (`HostedPage`) and Terminal (`TerminalPane`) can never be mounted twice at once.
import { CODE_TABS, type CodeTabName, type CodeViewName, isCodeTab } from "../electron/window-layout.ts";
import * as dock from "./dock.ts";

/** Default always-available Code pane tabs in canonical order. */
const DEFAULT_TABS: readonly CodeTabName[] = ["changes", "files", "terminal", "browser", "design", "canvas", "agent", "pinned"];

/** Canonical rank for stable insertion when restoring hidden/conditional tabs or closing a split. */
const TAB_RANK = new Map<string, number>(CODE_TABS.map((t, i) => [t, i]));

/** Maps a persisted `CodeViewName` (including Changes ranges and Files sub-views) to its top-level Code pane tab. */
export function codeTabOf(view: CodeViewName): CodeTabName {
	if (view === "base" || view === "turn" || view === "changes") return "changes";
	if (view === "artifacts" || view === "files") return "files";
	return view;
}

/** Inserts `item` into `items` before the first existing item with a higher canonical rank, preserving order. */
function insertOrdered(items: readonly string[], item: CodeTabName): string[] {
	if (items.includes(item)) return [...items];
	const rank = TAB_RANK.get(item) ?? CODE_TABS.length;
	const at = items.findIndex((existing) => (TAB_RANK.get(existing) ?? CODE_TABS.length) > rank);
	const next = [...items];
	next.splice(at < 0 ? next.length : at, 0, item);
	return next;
}

/** Replaces a node by id inside a dock tree. */
function mapNode(node: dock.Node, id: string, swap: (n: dock.Node) => dock.Node): dock.Node {
	if (node.id === id) return swap(node);
	if (node.kind === "group") return node;
	return { ...node, children: node.children.map((c) => mapNode(c, id, swap)) };
}

/** Single-group default Code pane tree with all standard tabs in canonical order. */
export function defaultCodeDock(front: CodeTabName = "files"): dock.Node {
	const items = DEFAULT_TABS.includes(front) ? [...DEFAULT_TABS] : insertOrdered(DEFAULT_TABS, front);
	return dock.group(items, front);
}

/** Restores a saved Code pane tree, enforcing global uniqueness across all groups. */
export function restoreCodeDock(raw: unknown, fallbackFront: CodeTabName = "files"): dock.Node {
	if (!raw) return defaultCodeDock(fallbackFront);
	const seen = new Set<CodeTabName>();
	const restored = dock.restore(raw, (x) => {
		if (!isCodeTab(x) || seen.has(x)) return undefined;
		seen.add(x);
		return x;
	});
	if (!restored || !dock.itemsOf(restored).length) return defaultCodeDock(fallbackFront);
	return dock.prune(restored);
}

/** Serializes a Code pane tree for persistence, dropping any unknown items. */
export function saveCodeDock(node: dock.Node): dock.Saved<CodeTabName> {
	return dock.save(node, (item) => (isCodeTab(item) ? item : undefined));
}

/**
 * Projects `tree` onto the exact `available` tabs for the active conversation without mutating `tree`:
 * - Keeps every surviving group/split ID so mutations map cleanly back onto `tree`.
 * - Enforces global uniqueness (each tab in `available` appears exactly once).
 * - Places any available tab absent from `tree` (e.g., conditional `running`/`board`/`participants`) into
 *   the first group in canonical order.
 * - Drops empty groups cleanly when a tab isn't available on the current conversation (e.g., `live-share`).
 */
export function resolveCodeDock(tree: dock.Node, available: readonly CodeTabName[], focused?: CodeTabName): dock.Node {
	if (!available.length) return dock.group([]);
	const allow = new Set<string>(available);
	const seen = new Set<string>();
	const filter = (node: dock.Node): dock.Node => {
		if (node.kind === "group") {
			const items = node.items.filter((i) => {
				if (!allow.has(i) || seen.has(i)) return false;
				seen.add(i);
				return true;
			});
			const front = node.front && items.includes(node.front) ? node.front : items[0];
			return { ...node, items, front };
		}
		return { ...node, children: node.children.map(filter) };
	};
	const pruned = dock.prune(filter(tree));
	const missing = available.filter((t) => !seen.has(t));
	if (!dock.itemsOf(pruned).length) {
		const id = dock.groupsOf(tree)[0]?.id ?? pruned.id;
		const front = focused && allow.has(focused) ? focused : available[0];
		return { kind: "group", id, items: [...available], front };
	}
	if (!missing.length) return pruned;
	const first = dock.groupsOf(pruned)[0];
	if (!first) return dock.group([...available], focused && allow.has(focused) ? focused : available[0]);
	let nextItems = [...first.items];
	for (const tab of missing) nextItems = insertOrdered(nextItems, tab);
	const front = first.front && nextItems.includes(first.front) ? first.front : nextItems[0];
	return mapNode(pruned, first.id, (g) => ({ ...(g as dock.Group), items: nextItems, front }));
}

/**
 * Brings `tab` to the front of whichever group already holds it, or inserts it in canonical order into
 * the first group if it isn't in `tree` yet (e.g., a newly opened conditional tab). Never duplicates.
 */
export function focusCodeTab(tree: dock.Node, tab: CodeTabName): dock.Node {
	const holder = dock.groupHolding(tree, tab);
	if (holder) return dock.setFront(tree, tab);
	const first = dock.groupsOf(tree)[0];
	if (!first) return defaultCodeDock(tab);
	return mapNode(tree, first.id, (g) => ({
		...(g as dock.Group),
		items: insertOrdered((g as dock.Group).items, tab),
		front: tab,
	}));
}

/**
 * Ensures any visible sibling tabs in `available` are materialized in `groupId` before splitting `tab`
 * out, so splitting a newly available conditional tab or a tab from a partially-visible group never
 * collapses the source group unexpectedly.
 */
function materializeForGroup(tree: dock.Node, groupId: string, available?: readonly CodeTabName[]): dock.Node {
	if (!available?.length) return tree;
	const target = dock.findGroup(tree, groupId);
	if (!target) return tree;
	const present = new Set(dock.itemsOf(tree));
	const missing = available.filter((t) => !present.has(t));
	if (!missing.length) return tree;
	let nextItems = [...target.items];
	for (const t of missing) nextItems = insertOrdered(nextItems, t);
	return mapNode(tree, groupId, (g) => ({ ...(g as dock.Group), items: nextItems, front: (g as dock.Group).front ?? nextItems[0] }));
}

/** Splits `tab` into a new group on `edge` of `groupId` (moving `tab`, never duplicating it). */
export function splitCodeTab(tree: dock.Node, groupId: string, edge: dock.Edge, tab: CodeTabName, available?: readonly CodeTabName[]): dock.Node {
	const seeded = materializeForGroup(tree, groupId, available);
	const target = dock.findGroup(seeded, groupId);
	if (!target) return seeded;
	// Remember the adjacent tab if `tab` was in front of its own group, so splitting stays predictable.
	const wasFront = target.front === tab && target.items.includes(tab);
	const at = target.items.indexOf(tab);
	const nextFront = wasFront && target.items.length > 1 ? target.items[at > 0 ? at - 1 : 1] : undefined;
	let next = dock.split(seeded, groupId, edge, tab, 0.5);
	if (nextFront && dock.findGroup(next, groupId)) {
		next = dock.setFront(next, nextFront);
	}
	return next;
}

/** Splits `tab` into a new group along an outer edge of the entire Code pane. */
export function splitCodeOuter(tree: dock.Node, edge: dock.Edge, tab: CodeTabName): dock.Node {
	return dock.splitWindow(tree, edge, tab, 0.5);
}

/** Moves `tab` into `groupId` (before `before`, or at the end) and brings it to front there. */
export function moveCodeTab(tree: dock.Node, groupId: string, tab: CodeTabName, before?: CodeTabName): dock.Node {
	return dock.insert(tree, groupId, tab, before);
}

/**
 * Closes a split group without losing any of its tools: merges all of `groupId`'s items back into an
 * adjacent remaining group in canonical order, keeping the neighbour's active tab in front.
 */
export function mergeCodeGroup(tree: dock.Node, groupId: string): dock.Node {
	const groups = dock.groupsOf(tree);
	if (groups.length <= 1) return tree;
	const index = groups.findIndex((g) => g.id === groupId);
	if (index < 0) return tree;
	const source = groups[index];
	const target = groups[index > 0 ? index - 1 : 1];
	let nextItems = [...target.items];
	for (const item of source.items) {
		if (isCodeTab(item)) nextItems = insertOrdered(nextItems, item);
	}
	let next = mapNode(tree, source.id, (g) => ({ ...(g as dock.Group), items: [], front: undefined }));
	next = mapNode(next, target.id, (g) => ({ ...(g as dock.Group), items: nextItems, front: (g as dock.Group).front ?? nextItems[0] }));
	return dock.prune(next);
}

/** Collapses all splits in the Code pane back into a single group in canonical order. */
export function unsplitCodeDock(tree: dock.Node, front?: CodeTabName): dock.Node {
	const all = dock.itemsOf(tree).filter(isCodeTab);
	let items: string[] = [];
	for (const item of all) items = insertOrdered(items, item);
	if (front && !items.includes(front)) items = insertOrdered(items, front);
	const firstId = dock.groupsOf(tree)[0]?.id;
	const resolvedFront = front && items.includes(front) ? front : items[0];
	return firstId ? { kind: "group", id: firstId, items, front: resolvedFront } : dock.group(items, resolvedFront);
}

/**
 * Updates child shares of `splitId`. When a conversation hides one of a split's children, maps the
 * resized shares back onto the matching visible children while preserving hidden children's shares.
 */
export function resizeCodeDock(tree: dock.Node, splitId: string, visibleChildIds: readonly string[], sizes: readonly number[]): dock.Node {
	const node = dock.findNode(tree, splitId);
	if (!node || node.kind !== "split") return tree;
	if (node.children.length === sizes.length && node.children.every((c, i) => c.id === visibleChildIds[i])) {
		return dock.resize(tree, splitId, [...sizes]);
	}
	const visibleIndexes = visibleChildIds.map((id) => node.children.findIndex((c) => c.id === id));
	if (visibleIndexes.length !== sizes.length || visibleIndexes.some((i) => i < 0)) return tree;
	const visibleBudget = visibleIndexes.reduce((sum, idx) => sum + (node.sizes[idx] ?? 0), 0);
	if (visibleBudget <= 0) return tree;
	const sumNew = sizes.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
	if (sumNew <= 0) return tree;
	const nextSizes = [...node.sizes];
	visibleIndexes.forEach((idx, i) => {
		nextSizes[idx] = (Math.max(0, sizes[i]) / sumNew) * visibleBudget;
	});
	return dock.resize(tree, splitId, nextSizes);
}

/** All tool tabs currently in front of any group in `tree`. */
export function visibleCodeTabs(tree: dock.Node): CodeTabName[] {
	const out: CodeTabName[] = [];
	for (const g of dock.groupsOf(tree)) {
		if (g.front && isCodeTab(g.front) && !out.includes(g.front)) out.push(g.front);
	}
	return out;
}
