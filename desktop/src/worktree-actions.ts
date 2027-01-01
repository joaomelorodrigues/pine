import type { WorktreeInfo } from "./api.ts";
import { plural } from "./text.ts";

export type WorktreeAction = "merge" | "squash" | "update" | "commit" | "discard" | "keep";

export interface WorktreePickerItem {
	value: WorktreeAction;
	label: string;
	about?: string;
	tone?: "bad";
}

export interface WorktreeMenuEntry {
	id: string;
	label: string;
	enabled?: boolean;
	separator?: boolean;
	danger?: boolean;
}

const WORKTREE_ACTION_SET = new Set<string>(["merge", "squash", "update", "commit", "discard", "keep"]);

/** Parses a menu entry id produced by `worktreeMenuEntries` (`worktree:<action>`). */
export function parseWorktreeAction(id: string | undefined | null): WorktreeAction | undefined {
	if (!id?.startsWith("worktree:")) return undefined;
	const action = id.slice("worktree:".length);
	return WORKTREE_ACTION_SET.has(action) ? (action as WorktreeAction) : undefined;
}

export const WORKTREE_COMMIT_PROMPT = "Commit what you changed in this worktree that is meant to stay, with a message that says what it does.";

/** Whether discarding this worktree loses neither unmerged commits nor uncommitted changes. */
export const worktreeSafeToDiscard = (w: WorktreeInfo): boolean => Boolean(w.merged && !w.dirty);

/** Short human summary of where a worktree stands against its base, for menu headings. */
export function worktreeSummary(w: WorktreeInfo): string {
	if (w.gone) return `missing folder · base ${w.base}`;
	const parts: string[] = [];
	if (w.ahead) parts.push(`${plural(w.ahead, "commit")} ahead of ${w.base}`);
	if (w.behind) parts.push(w.ahead ? `${w.behind} behind` : `${plural(w.behind, "commit")} behind ${w.base}`);
	if (w.dirty) parts.push(`${plural(w.dirty, "file")} not committed`);
	if (!parts.length) return w.merged ? `up to date with ${w.base}` : `from ${w.base}`;
	return parts.join(" · ");
}

/** Whether `w.base` is a remote-tracking ref (e.g. `origin/next`) whose upstream may be ahead even when local `behind === 0`. */
const isRemoteBase = (w: WorktreeInfo): boolean => !w.mergeable && w.base.includes("/");

/**
 * The actions a single worktree's chip offers right now, matching what the daemon accepts for it:
 * merging and updating need a clean worktree (and update needs the folder on disk); committing needs
 * uncommitted changes on disk; discarding is always available.
 */
export function worktreeActions(w: WorktreeInfo): WorktreeAction[] {
	const out: WorktreeAction[] = [];
	if (w.mergeable && w.ahead && !w.dirty) out.push("merge", "squash");
	if ((w.behind || isRemoteBase(w)) && !w.dirty && !w.gone) out.push("update");
	if (w.dirty && !w.gone) out.push("commit");
	out.push("discard", "keep");
	return out;
}

/** Actions offered by every worktree's chip in `list` (their intersection, in chip order). */
export function commonWorktreeActions(list: WorktreeInfo[]): WorktreeAction[] {
	if (!list.length) return [];
	const [first, ...rest] = list.map((w) => worktreeActions(w));
	const sets = rest.map((a) => new Set(a));
	return first.filter((a) => sets.every((s) => s.has(a)));
}

/** The picker title and items for one worktree's chip. */
export function singleWorktreePicker(w: WorktreeInfo): { title: string; items: WorktreePickerItem[] } {
	const actions = worktreeActions(w);
	const stand = `${plural(w.ahead, "commit")} ahead of ${w.base}${w.behind ? `, ${w.behind} behind` : ""}${w.dirty ? `, ${plural(w.dirty, "file")} not committed` : ""}`;
	const safe = worktreeSafeToDiscard(w);
	const items: WorktreePickerItem[] = [];
	if (actions.includes("merge")) items.push({ value: "merge", label: `Merge into ${w.base}`, about: stand });
	if (actions.includes("squash")) items.push({ value: "squash", label: `Squash into ${w.base}`, about: "All of it as one commit" });
	if (actions.includes("update")) items.push({ value: "update", label: `Update from ${w.base}`, about: w.behind ? `Bring the ${plural(w.behind, "new commit")} from ${w.base} into the worktree` : `Fetch and merge any new commits from ${w.base}` });
	if (actions.includes("commit")) items.push({ value: "commit", label: "Ask the agent to commit", about: "A merge only includes committed changes" });
	if (actions.includes("discard")) items.push({ value: "discard", label: "Discard the worktree…", about: safe ? "Everything in it is merged" : "The worktree's changes and branch are deleted", tone: safe ? undefined : "bad" });
	if (actions.includes("keep")) items.push({ value: "keep", label: "Discard, keep the branch", about: `Deletes the folder but keeps ${w.branch} in git` });
	return { title: `${w.branch} · ${stand}`, items };
}

/**
 * The picker title and items for several selected worktrees: strictly the common denominator of what
 * each worktree's chip offers, and discarding is marked safe only when every worktree is merged and clean.
 */
export function multiWorktreePicker(list: WorktreeInfo[]): { title: string; items: WorktreePickerItem[]; sameBase?: string; unsafe: WorktreeInfo[] } {
	const n = list.length;
	const actions = commonWorktreeActions(list);
	const bases = [...new Set(list.map((w) => w.base))];
	const sameBase = bases.length === 1 ? bases[0] : undefined;
	const aheadCount = list.filter((w) => w.ahead > 0).length;
	const behindCount = list.filter((w) => w.behind > 0).length;
	const dirtyCount = list.filter((w) => w.dirty > 0).length;
	const goneCount = list.filter((w) => w.gone).length;
	const parts: string[] = [];
	if (aheadCount) parts.push(aheadCount === n ? "all ahead" : `${aheadCount} ahead`);
	if (behindCount) parts.push(behindCount === n ? "all behind" : `${behindCount} behind`);
	if (dirtyCount) parts.push(dirtyCount === n ? "all with uncommitted changes" : `${dirtyCount} with uncommitted changes`);
	if (goneCount) parts.push(`${goneCount} missing folder`);
	if (!parts.length) parts.push("all up to date");
	const title = `${plural(n, "worktree")}${sameBase ? ` on ${sameBase}` : ""} · ${parts.join(", ")}`;
	const unsafe = list.filter((w) => !worktreeSafeToDiscard(w));
	const allSafe = unsafe.length === 0;
	const totalCommits = list.reduce((sum, w) => sum + w.ahead, 0);
	const totalDirty = list.reduce((sum, w) => sum + w.dirty, 0);
	const items: WorktreePickerItem[] = [];
	if (actions.includes("merge")) items.push({ value: "merge", label: sameBase ? `Merge ${n} worktrees into ${sameBase}` : `Merge ${n} worktrees into their bases`, about: `${plural(totalCommits, "commit")} across ${n} worktrees` });
	if (actions.includes("squash")) items.push({ value: "squash", label: sameBase ? `Squash ${n} worktrees into ${sameBase}` : `Squash ${n} worktrees into their bases`, about: "Each worktree as one commit" });
	if (actions.includes("update")) items.push({ value: "update", label: sameBase ? `Update ${n} worktrees from ${sameBase}` : `Update ${n} worktrees from their bases`, about: sameBase ? `Bring new commits from ${sameBase} into each worktree` : "Bring new commits from each base into its worktree" });
	if (actions.includes("commit")) items.push({ value: "commit", label: "Ask the agents to commit", about: `${plural(totalDirty, "file")} not committed · a merge only includes committed changes` });
	if (actions.includes("discard")) items.push({ value: "discard", label: `Discard ${n} worktrees…`, about: allSafe ? "Everything in them is merged" : unsafe.length === n ? "Their changes and branches are deleted" : `${unsafe.length} of ${n} have unmerged or uncommitted changes`, tone: allSafe ? undefined : "bad" });
	if (actions.includes("keep")) items.push({ value: "keep", label: `Discard ${n}, keep their branches`, about: totalDirty ? `Deletes the folders and uncommitted files, keeps all ${n} branches in git` : `Deletes the folders but keeps all ${n} branches in git` });
	return { title, items, sameBase, unsafe };
}

/**
 * Clickable menu entries (for a context submenu or the selection bar's dropdown) offering strictly
 * the common denominator of what every selected worktree's chip shows.
 */
export function worktreeMenuEntries(list: WorktreeInfo[]): WorktreeMenuEntry[] {
	if (!list.length) return [];
	const n = list.length;
	const actions = commonWorktreeActions(list);
	const bases = [...new Set(list.map((w) => w.base))];
	const sameBase = bases.length === 1 ? bases[0] : undefined;
	const allSafe = list.every((w) => worktreeSafeToDiscard(w));
	const out: WorktreeMenuEntry[] = [];
	if (actions.includes("merge")) out.push({ id: "worktree:merge", label: n === 1 ? `Merge into ${list[0].base}` : sameBase ? `Merge ${n} into ${sameBase}` : `Merge ${n} into Their Bases` });
	if (actions.includes("squash")) out.push({ id: "worktree:squash", label: n === 1 ? `Squash into ${list[0].base}` : sameBase ? `Squash ${n} into ${sameBase}` : `Squash ${n} into Their Bases` });
	if (actions.includes("update")) out.push({ id: "worktree:update", label: n === 1 ? `Update from ${list[0].base}` : sameBase ? `Update ${n} from ${sameBase}` : `Update ${n} from Their Bases` });
	if (actions.includes("commit")) out.push({ id: "worktree:commit", label: n === 1 ? "Ask the Agent to Commit" : "Ask the Agents to Commit" });
	if (out.length && (actions.includes("discard") || actions.includes("keep"))) out.push({ id: "sep-worktree", label: "", separator: true });
	if (actions.includes("discard")) {
		const label = n === 1 ? (allSafe ? "Discard Worktree" : "Discard Worktree…") : allSafe ? `Discard ${n} Worktrees` : `Discard ${n} Worktrees…`;
		out.push({ id: "worktree:discard", label, danger: !allSafe });
	}
	if (actions.includes("keep")) out.push({ id: "worktree:keep", label: n === 1 ? "Discard, Keep Branch" : `Discard ${n}, Keep Branches` });
	return out;
}
