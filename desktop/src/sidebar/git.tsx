import { GitBranchIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import type { GitBrief, GitPrBrief } from "../api.ts";
import { count, plural } from "../text.ts";

// Folder headings use the full row. In a conversation the time, agent and indent vary,
// so only the space shared by the title and chip counts towards its breakpoints.
const SHOW_BRANCH_LATE = "hidden @[340px]/row:inline";
const SHOW_SYNC_LATE = "hidden @[340px]/row:inline-flex";
const SHOW_FOLDER_SYNC = "hidden @[280px]/row:inline-flex";
const SHOW_BRANCH = "hidden @[240px]/row:inline";
const SHOW_ROW_GIT = "hidden @[84px]/details:inline-flex";
const SHOW_ONE = "hidden @[96px]/details:inline-flex";
const SHOW_PR = "hidden @[128px]/details:inline-flex";
const SHOW_PAIR = "hidden @[160px]/details:inline-flex";
const SHOW_STACK = "hidden @[160px]/details:inline";
const SHOW_SYNC_LATE_ROW = "hidden @[212px]/details:inline-flex";
const SHOW_DIFF_LATE = "hidden @[312px]/details:inline-flex";

/** Accept only plain `https://github.com/...` PR links before handing them to the OS browser. */
export function safeGitHubPrUrl(url: string | undefined): string | undefined {
	if (!url || !url.startsWith("https://github.com/") || /\s/.test(url)) return undefined;
	try {
		return new URL(url).origin === "https://github.com" ? url : undefined;
	} catch {
		return undefined;
	}
}

const CLICKABLE_BADGE = "cursor-pointer hover:border-border hover:bg-accent";

function badgeAction(
	role: "link" | "button",
	action: "git-pr" | "git-changes",
	label: string,
	onActivate: () => void,
	showTitle: boolean,
) {
	return {
		role,
		tabIndex: 0,
		"data-action": action,
		"aria-label": label,
		title: showTitle ? label : undefined,
		onPointerDown: (e: PointerEvent) => {
			if (e.button === 0) e.stopPropagation();
		},
		onMouseDown: (e: MouseEvent) => {
			if (e.button === 0) e.stopPropagation();
		},
		onClick: (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			onActivate();
		},
		onKeyDown: (e: KeyboardEvent) => {
			if (e.key !== "Enter" && (role !== "button" || e.key !== " ")) return;
			e.preventDefault();
			e.stopPropagation();
			onActivate();
		},
	};
}

/** Semantic text color token for a pull request's state. */
export function prTone(state: GitPrBrief["state"]): string {
	if (state === "open") return "text-add";
	if (state === "merged") return "text-merged";
	if (state === "closed") return "text-del";
	return "text-muted-foreground";
}

/** Semantic background color token for a 6px CI status dot. */
export function ciDotTone(ci: GitPrBrief["ci"]): string | undefined {
	if (ci === "pass") return "bg-add";
	if (ci === "fail") return "bg-del";
	if (ci === "pending") return "bg-warn";
	return undefined;
}

/** Semantic text color token for a CI status label. */
export function ciTextTone(ci: GitPrBrief["ci"]): string | undefined {
	if (ci === "pass") return "text-add";
	if (ci === "fail") return "text-del";
	if (ci === "pending") return "text-warn";
	return undefined;
}

/** Plain-language label for a CI check status. */
export function ciLabel(ci: NonNullable<GitPrBrief["ci"]>): string {
	if (ci === "pass") return "CI passing";
	if (ci === "fail") return "CI failing";
	return "CI pending";
}

/** Whether a worktree row has inline git status worth showing beside its title. */
export function hasGitCounts(git: GitBrief | undefined): boolean {
	return Boolean(git && !git.gone && (git.merged || git.ahead > 0 || git.behind > 0 || git.dirty > 0 || (git.added ?? 0) > 0 || (git.removed ?? 0) > 0 || git.pr || git.stack));
}

/** Plain-language summary of git state for a folder's or worktree's tooltip (never truncated). */
export function gitTitle(git: GitBrief, kind: "folder" | "worktree"): string {
	if (git.gone) return "worktree folder missing";
	const parts: string[] = [];
	if (kind === "folder" && git.branch) parts.push(`branch ${git.branch}`);
	if (kind === "worktree" && git.merged && !git.dirty) {
		parts.push(git.base ? `merged into ${git.base}` : "merged");
	} else {
		const cmp = git.base ? (kind === "worktree" ? ` vs ${git.base}` : ` of ${git.base}`) : "";
		if (git.ahead > 0 && git.behind > 0) parts.push(`${git.ahead} ahead, ${git.behind} behind${cmp}`);
		else if (git.ahead > 0) parts.push(`${git.ahead} ahead${cmp}`);
		else if (git.behind > 0) parts.push(`${git.behind} behind${cmp}`);
		const diff = [git.added ? `+${git.added}` : "", git.removed ? `−${git.removed}` : ""].filter(Boolean).join(" ");
		if (kind === "worktree" && git.ahead > 0) {
			if (diff) parts.push(diff);
			if (git.dirty > 0) parts.push(plural(git.dirty, "uncommitted change"));
		} else if (git.dirty > 0) {
			parts.push(diff ? `${plural(git.dirty, "uncommitted change")} (${diff})` : plural(git.dirty, "uncommitted change"));
		} else if (diff) {
			parts.push(diff);
		}
	}
	if (git.pr) {
		const ci = git.pr.ci ? `, ${ciLabel(git.pr.ci)}` : "";
		const prSummary = `PR #${git.pr.number} (${git.pr.state}${ci})`;
		parts.push(git.pr.title ? `${prSummary}: ${git.pr.title}` : prSummary);
	}
	if (git.stack) {
		const edge = git.branch ? `${git.stack.parent} ← ${git.branch}` : `on ${git.stack.parent}`;
		parts.push(`stack ${git.stack.index}/${git.stack.size} (${edge})`);
	}
	return parts.join(" · ");
}

/**
 * Git indicator for a folder header (`ProjectLine`):
 * - With a PR: secondary `<Badge>` pill (`[⎇ #312 ●]`, matching worktree PR chips) so pills stay reserved for PRs and worktrees.
 * - Without a PR: calm bare metadata (`⎇ next`, `⎇ main ↓71 ●`) in muted ink without a pill background,
 *   hiding completely below `@[240px]/row` when the folder is clean with no sync so no orphan branch icon remains.
 * Right-aligned on the exact same vertical rail as worktree `GitCounts`.
 */
export function FolderGitChip({ git, className, onOpenPr, showTitle = true }: { git: GitBrief; className?: string; onOpenPr?: (url: string) => void; showTitle?: boolean }) {
	if (!git.branch) return null;
	const hasPr = Boolean(git.pr);
	const prActive = git.pr?.state === "open" || git.pr?.state === "draft";
	const hasSync = hasPr ? prActive && git.behind > 0 : git.ahead > 0 || git.behind > 0;
	const ciTone = ciDotTone(git.pr?.ci);
	const collapsedSyncTone = !git.dirty && !ciTone && hasSync ? (git.behind > 0 ? "bg-warn" : "bg-add") : undefined;
	if (hasPr && git.pr) {
		const prUrl = onOpenPr ? safeGitHubPrUrl(git.pr.url) : undefined;
		const action = prUrl ? badgeAction("link", "git-pr", `Open PR #${git.pr.number} on GitHub`, () => onOpenPr!(prUrl), showTitle) : undefined;
		return (
			<Badge
				variant="secondary"
				data-slot="project-branch"
				{...action}
				className={cn(
					"shrink-0 justify-start @[340px]/row:min-w-0 @[340px]/row:max-w-[65%] @[340px]/row:shrink",
					action && CLICKABLE_BADGE,
					className,
				)}
			>
				<GitBranchIcon data-icon="inline-start" className="shrink-0 @[212px]/row:hidden @[264px]/row:block" />
				<span data-slot="git-branch" className={cn(SHOW_BRANCH_LATE, "min-w-0 truncate font-mono")}>{git.branch}</span>
				<span data-slot="git-pr" className="hidden shrink-0 items-center gap-0.5 font-mono tabular-nums @[212px]/row:inline-flex">
					<span className={prTone(git.pr.state)}>#{git.pr.number}</span>
					{ciTone ? <span data-slot="git-ci" className={cn("size-1.5 shrink-0 rounded-full", ciTone)} aria-label={ciLabel(git.pr.ci!)} /> : null}
				</span>
				{hasSync ? (
					<span data-slot="git-sync" className={cn(SHOW_SYNC_LATE, "shrink-0 items-center gap-1 font-mono tabular-nums")}>
						{git.behind > 0 ? <span className="text-warn">↓{count(git.behind)}</span> : null}
					</span>
				) : null}
				{ciTone ? (
					<span data-slot="git-ci-dot" className={cn("size-1.5 shrink-0 rounded-full @[212px]/row:hidden", ciTone)} aria-label={ciLabel(git.pr.ci!)} />
				) : null}
				{git.dirty > 0 ? (
					<span data-slot="git-dirty" className="size-1.5 shrink-0 rounded-full bg-warn" aria-label={plural(git.dirty, "uncommitted change")} />
				) : collapsedSyncTone ? (
					<span data-slot="git-sync-dot" className={cn("size-1.5 shrink-0 rounded-full @[340px]/row:hidden", collapsedSyncTone)} />
				) : null}
			</Badge>
		);
	}
	const hasSignal = git.dirty > 0 || hasSync;
	return (
		<span
			data-slot="project-branch"
			className={cn(
				hasSignal ? "inline-flex" : "hidden @[240px]/row:inline-flex",
				"shrink-0 items-center justify-start gap-1 overflow-hidden text-xs font-medium whitespace-nowrap text-sidebar-section @[240px]/row:min-w-0 @[240px]/row:max-w-[65%] @[240px]/row:shrink [&>svg]:size-3",
				className,
			)}
		>
			<GitBranchIcon className="shrink-0" />
			<span data-slot="git-branch" className={cn(SHOW_BRANCH, "min-w-0 truncate font-mono")}>{git.branch}</span>
			{hasSync ? (
				<span data-slot="git-sync" className={cn(SHOW_FOLDER_SYNC, "shrink-0 items-center gap-1 font-mono tabular-nums")}>
					{git.ahead > 0 ? <span className="text-add">↑{count(git.ahead)}</span> : null}
					{git.behind > 0 ? <span className="text-warn">↓{count(git.behind)}</span> : null}
				</span>
			) : null}
			{git.dirty > 0 ? (
				<span data-slot="git-dirty" className="size-1.5 shrink-0 rounded-full bg-warn" aria-label={plural(git.dirty, "uncommitted change")} />
			) : collapsedSyncTone ? (
				<span data-slot="git-sync-dot" className={cn("size-1.5 shrink-0 rounded-full @[280px]/row:hidden", collapsedSyncTone)} />
			) : null}
		</span>
	);
}

/** Match the folder chip. Keep CI or dirty state when the full PR or diff would crowd out the title. */
export function GitCounts({
	git,
	className,
	onOpenPr,
	onOpenChanges,
	showTitle = true,
}: {
	git: GitBrief;
	className?: string;
	onOpenPr?: (url: string) => void;
	onOpenChanges?: () => void;
	showTitle?: boolean;
}) {
	if (git.gone) return null;
	// A merged PR (`#number` in text-merged) replaces the standalone merged badge so both never show together.
	if (git.merged && !git.dirty && !git.pr && !git.stack) {
		return (
			<Badge variant="secondary" data-slot="row-git" className={cn("hidden font-mono tabular-nums @[128px]/details:inline-flex", className)}>
				<span className="text-merged">merged</span>
			</Badge>
		);
	}
	const added = git.added ?? 0;
	const removed = git.removed ?? 0;
	const hasPr = Boolean(git.pr);
	const prActive = git.pr?.state === "open" || git.pr?.state === "draft";
	const hasDiff = (added > 0 || removed > 0) && (!hasPr || prActive);
	const hasSync = hasPr ? prActive && git.behind > 0 : git.ahead > 0 || git.behind > 0;
	const hasRemote = Boolean(git.pr || git.stack);
	const showMerged = Boolean(git.merged && !git.dirty && git.pr?.state !== "merged");
	if (!hasSync && !git.dirty && !hasDiff && !hasRemote && !showMerged) return null;
	const prUrl = git.pr && onOpenPr ? safeGitHubPrUrl(git.pr.url) : undefined;
	const action = prUrl
		? badgeAction("link", "git-pr", `Open PR #${git.pr!.number} on GitHub`, () => onOpenPr!(prUrl), showTitle)
		: onOpenChanges && (hasDiff || git.dirty > 0)
			? badgeAction("button", "git-changes", "Open Changes", onOpenChanges, showTitle)
			: undefined;
	const ciTone = ciDotTone(git.pr?.ci);
	const showDirty = git.dirty > 0 && (!hasPr || !ciTone);
	// Two sync counts can fill 104px even after abbreviation. A lone, small count fits much earlier.
	const both = git.ahead > 0 && git.behind > 0;
	const single = Math.max(git.ahead, git.behind) < 10 ? SHOW_ONE : SHOW_PR;
	const sync = hasPr || (git.stack && both) ? SHOW_SYNC_LATE_ROW : both ? SHOW_PAIR : single;
	const rowShow = showDirty || ciTone ? SHOW_ROW_GIT : hasPr ? SHOW_PR : hasSync && !both ? single : SHOW_PAIR;
	const syncShow = cn(sync, hasDiff && !hasRemote && "@[160px]/details:hidden");
	return (
		<Badge variant="secondary" data-slot="row-git" {...action} className={cn(rowShow, "shrink-0 justify-start font-mono tabular-nums", action && CLICKABLE_BADGE, className)}>
			{showMerged ? <span className="text-merged">merged</span> : null}
			{hasSync ? (
				<span data-slot="git-sync" className={cn(syncShow, "items-center gap-1")}>
					{!hasPr && git.ahead > 0 ? <span className="text-add">↑{count(git.ahead)}</span> : null}
					{git.behind > 0 ? <span className="text-warn">↓{count(git.behind)}</span> : null}
				</span>
			) : null}
			{hasDiff ? (
				<span data-slot="git-diff" className={cn(hasRemote ? SHOW_DIFF_LATE : SHOW_PAIR, "items-center gap-1")}>
					{added > 0 ? <span className="text-add">+{count(added)}</span> : null}
					{removed > 0 ? <span className="text-del">−{count(removed)}</span> : null}
				</span>
			) : null}
			{git.pr ? (
				<span data-slot="git-pr" className={cn(SHOW_PR, "items-center gap-0.5")}>
					<span className={prTone(git.pr.state)}>#{git.pr.number}</span>
					{ciTone ? <span data-slot="git-ci" className={cn("size-1.5 shrink-0 rounded-full", ciTone)} aria-label={ciLabel(git.pr.ci!)} /> : null}
				</span>
			) : null}
			{ciTone ? (
				<span data-slot="git-ci-dot" className={cn("size-1.5 shrink-0 rounded-full @[128px]/details:hidden", ciTone)} aria-label={ciLabel(git.pr!.ci!)} />
			) : null}
			{git.stack ? (
				<span data-slot="git-stack" className={cn(git.stack.size > 9 && hasPr ? "hidden @[180px]/details:inline" : SHOW_STACK, "font-mono tabular-nums text-muted-foreground")}>
					{git.stack.index}/{git.stack.size}
				</span>
			) : null}
			{showDirty ? (
				!hasDiff && !hasSync && !hasRemote ? (
					<span data-slot="git-dirty" className="inline-flex items-center gap-1 text-warn" aria-label={plural(git.dirty, "uncommitted change")}>
						<span className="size-1.5 rounded-full bg-warn" />
						<span className="hidden @[128px]/details:inline">{count(git.dirty)}</span>
					</span>
				) : (
					<span
						data-slot="git-dirty"
						className={cn("size-1.5 shrink-0 rounded-full bg-warn", !hasSync && !hasRemote && "@[160px]/details:hidden")}
						aria-label={plural(git.dirty, "uncommitted change")}
					/>
				)
			) : null}
		</Badge>
	);
}
