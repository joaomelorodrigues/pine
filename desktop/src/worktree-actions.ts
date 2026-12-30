import type { WorktreeInfo } from "./api.ts";
import { plural } from "./text.ts";

export type WorktreeAction = "merge" | "squash" | "update" | "commit" | "discard" | "keep";

export interface WorktreePickerItem {
	value: WorktreeAction;
	label: string;
	about?: string;
	tone?: "bad";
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

