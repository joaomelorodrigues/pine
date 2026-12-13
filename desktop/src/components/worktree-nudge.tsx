import { useEffect, useState } from "react";
import { FolderGit2Icon, GitBranchIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { WorktreeNudgeCandidate } from "../api.ts";
import { prTone } from "../sidebar/git.tsx";

export interface WorktreeNudgeBarProps {
	candidates: ReadonlyArray<WorktreeNudgeCandidate>;
	/** Disables Attach, Choose folder, and worktree selection while a turn is running. */
	busy?: boolean;
	onAttach: (path: string) => void;
	onDismiss: (paths: string[]) => void;
	/** Opens the Folder menu below the composer when editing a main repository without a worktree. */
	onOpenFolderMenu?: () => void;
}

const candidateLabel = (c: WorktreeNudgeCandidate) => `${c.branch || c.label}${c.pr ? ` (#${c.pr.number})` : ""}`;

/**
 * Non-blocking strip above the composer when an unattached Agent workspace
 * conversation edits a git repo or an orphan linked worktree.
 */
export function WorktreeNudgeBar({ candidates, busy, onAttach, onDismiss, onOpenFolderMenu }: WorktreeNudgeBarProps) {
	const worktrees = candidates.filter((c) => c.kind === "worktree");
	const repos = candidates.filter((c) => c.kind === "repo");
	const firstPath = worktrees[0]?.path ?? "";
	const [selected, setSelected] = useState(firstPath);

	useEffect(() => {
		if (!worktrees.some((w) => w.path === selected)) setSelected(firstPath);
	}, [firstPath, selected, worktrees]);

	if (!worktrees.length && !repos.length) return null;

	const mode = worktrees.length > 1 ? "multi" : worktrees.length === 1 ? "worktree" : "repo";
	const wt = worktrees[0];
	const repo = repos[0];
	const active = worktrees.find((w) => w.path === selected) ?? wt;
	const activePath = active?.path ?? "";
	const items = worktrees.map((w) => ({ value: w.path, label: candidateLabel(w) }));
	const busyTitle = busy ? "Wait for the current turn to finish" : undefined;

	return (
		<Item variant="outline" size="xs" data-worktree-nudge={mode} className="@container/nudge bg-card">
			<ItemMedia variant="icon">{mode === "repo" ? <FolderGit2Icon /> : <GitBranchIcon />}</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="line-clamp-none w-full min-w-0 font-normal text-muted-foreground">
					<span className="wrap-anywhere">
						{mode === "worktree" ? (
							<>
								This chat edited <code className="font-mono text-foreground" title={wt.path}>{wt.branch || wt.label}</code>
								{wt.pr ? (
									<>
										{" "}
										<span className={cn("font-mono tabular-nums", prTone(wt.pr.state))}>#{wt.pr.number}</span>
									</>
								) : null}{" "}
								— attach it for git &amp; PR tracking?
							</>
						) : mode === "multi" ? (
							<>This chat edited {worktrees.length} worktrees — attach one?</>
						) : (
							<>
								This chat edited <code className="font-mono text-foreground" title={repo.path}>{repo.label}</code> — attach a folder for git &amp; PR tracking.
							</>
						)}
					</span>
				</ItemTitle>
			</ItemContent>
			<ItemActions className="min-w-0 max-w-full justify-end @max-lg/nudge:basis-full">
				{mode === "multi" ? (
					<Select items={items} value={activePath} disabled={busy} onValueChange={(v) => v && setSelected(v)}>
						<SelectTrigger size="sm" aria-label="Choose worktree" title={busyTitle} className="max-w-52 min-w-0">
							<SelectValue className="min-w-0">
								<span className="truncate">{active.branch || active.label}</span>
								{active.pr ? <span className="shrink-0 tabular-nums">#{active.pr.number}</span> : null}
							</SelectValue>
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false} align="end" className="w-auto min-w-(--anchor-width) max-w-[min(24rem,var(--available-width))]">
							<SelectGroup>
								{items.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										<span className="font-mono whitespace-normal wrap-anywhere">{item.label}</span>
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				) : null}
				{mode !== "repo" ? (
					<Button
						variant="outline"
						size="sm"
						disabled={busy || !activePath}
						title={busyTitle}
						onClick={() => onAttach(activePath)}
					>
						Attach
					</Button>
				) : onOpenFolderMenu ? (
					<Button variant="link" size="sm" disabled={busy} title={busyTitle} onClick={onOpenFolderMenu}>
						Choose folder
					</Button>
				) : null}
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={mode === "repo" ? "Dismiss repository suggestion" : "Dismiss worktree suggestion"}
					onClick={() => onDismiss(candidates.map((c) => c.path))}
				>
					<XIcon />
				</Button>
			</ItemActions>
		</Item>
	);
}
