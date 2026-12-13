import type { SidebarLayout } from "../bridge.ts";

const RAIL_STRAIGHT = "border-l border-sidebar-border pl-1";
/** Intermediate sibling in curved/flush mode: matches the 10px gutter of `RAIL_CURVED` (1px border + 9px padding). */
const RAIL_CURVED_MID = "border-l border-sidebar-border pl-[9px]";
/** Curved rail with a crisp 4px bend and 7px tail in a 10px gutter, leaving 3px clear of the row highlight. */
const RAIL_CURVED = "relative pl-2.5 before:pointer-events-none before:absolute before:top-0 before:bottom-4 before:left-0 before:w-[7px] before:rounded-bl-[4px] before:border-b before:border-l before:border-sidebar-border before:content-['']";
/** Curved rail ending at the vertical center of a compact (`size="sm"`, `h-7`) row such as a running sub-task. */
const RAIL_CURVED_SM = "relative pl-2.5 before:pointer-events-none before:absolute before:top-0 before:bottom-3.5 before:left-0 before:w-[7px] before:rounded-bl-[4px] before:border-b before:border-l before:border-sidebar-border before:content-['']";

/** Subtle left vertical rail centered beneath a 16px leading icon (p-2 + 8px - 0.5px border), keeping the right edge flush. */
export const TREE_RAIL = `ml-[15.5px] ${RAIL_STRAIGHT}`;
export const TREE_RAIL_CURVED = `ml-[15.5px] ${RAIL_CURVED}`;

/** Subtle left vertical rail centered beneath a 24px `AgentAvatar size="sm"` (p-2 + 12px - 0.5px border), keeping the right edge flush. */
export const AGENT_RAIL = `ml-[19.5px] ${RAIL_STRAIGHT}`;
export const AGENT_RAIL_CURVED = `ml-[19.5px] ${RAIL_CURVED}`;
export const AGENT_RAIL_CURVED_SM = `ml-[19.5px] ${RAIL_CURVED_SM}`;

/** Rail classes for a 16px-icon parent (`ProjectLine`, `ConversationGroup`); `always` keeps level-2 nesting visible in `flush` mode, `straight` keeps multi-section containers on a straight vertical guide. */
export const treeRail = (layout: SidebarLayout, always = false, straight = false): string | undefined => {
	if (layout === "tree") return TREE_RAIL;
	const active = layout === "curved" || always;
	return active ? (straight ? TREE_RAIL : TREE_RAIL_CURVED) : undefined;
};

/** Rail classes for a 24px-avatar parent (`AgentSection`, or wide-slot children); `always` keeps level-2 nesting visible in `flush` mode, `sm` centers the curve on `h-7` rows, `straight` keeps multi-section containers on a straight vertical guide. */
export const agentRail = (layout: SidebarLayout, always = false, sm = false, straight = false): string | undefined => {
	if (layout === "tree") return AGENT_RAIL;
	const active = layout === "curved" || always;
	if (!active) return undefined;
	return straight ? AGENT_RAIL : sm ? AGENT_RAIL_CURVED_SM : AGENT_RAIL_CURVED;
};

/**
 * Nested rail offsets for rows inside the same Listbox (conversation branches and running sub-tasks), capped at four
 * levels. Each step adds 20.5px in `tree` mode (border 1px + pl-1 4px + p-2 8px + icon/2 8px - 0.5px) or 25.5px in
 * curved/flush mode (10px rail gutter instead of 5px) so its 1px rail stays centered beneath its parent row's 16px icon.
 */
const NEST_OFFSET_STRAIGHT = ["", "ml-[15.5px]", "ml-9", "ml-[56.5px]", "ml-[77px]"] as const;
const NEST_OFFSET_CURVED = ["", "ml-[15.5px]", "ml-[41px]", "ml-[66.5px]", "ml-[92px]"] as const;

/** Same nested rail offsets shifted +4px when `depth = 0` sits in a 24px wide slot (flush under a 24px `AgentAvatar size="sm"`). */
const NEST_OFFSET_WIDE_STRAIGHT = ["", "ml-[19.5px]", "ml-10", "ml-[60.5px]", "ml-[81px]"] as const;
const NEST_OFFSET_WIDE_CURVED = ["", "ml-[19.5px]", "ml-[45px]", "ml-[70.5px]", "ml-[96px]"] as const;

/**
 * Nesting classes for a row at `depth` inside a sidebar Listbox (`0` is flush-left). In curved and flush layouts, the
 * last sibling at `depth` closes the rail with a curved tail (`last`) and intermediate siblings share its 10px gutter;
 * `tree` mode keeps a straight 5px vertical rail. `sm` centers the curve on compact `h-7` rows (`SubtaskRow`); `wide`
 * shifts offsets +4px when `depth = 0` aligns with a 24px `AgentAvatar size="sm"` in flush mode.
 */
export function nest(depth: number, layout: SidebarLayout = "curved", last = false, sm = false, wide = false): string {
	const curved = layout !== "tree";
	const offsets = wide
		? curved
			? NEST_OFFSET_WIDE_CURVED
			: NEST_OFFSET_WIDE_STRAIGHT
		: curved
			? NEST_OFFSET_CURVED
			: NEST_OFFSET_STRAIGHT;
	const offset = offsets[Math.min(Math.max(depth, 0), offsets.length - 1)];
	if (!offset) return "";
	const rail = !curved ? RAIL_STRAIGHT : last ? (sm ? RAIL_CURVED_SM : RAIL_CURVED) : RAIL_CURVED_MID;
	return `${offset} ${rail}`;
}

/** Whether a threaded row at `index` is the last sibling at its depth under its parent (no later row at the same depth before ascending). */
export function isLastAtDepth(rows: ReadonlyArray<{ depth: number }>, index: number): boolean {
	const d = rows[index]?.depth ?? 0;
	if (d <= 0) return false;
	for (let j = index + 1; j < rows.length; j++) {
		if (rows[j].depth < d) return true;
		if (rows[j].depth === d) return false;
	}
	return true;
}
