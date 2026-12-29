import { BrainIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, PencilIcon, RotateCcwIcon, Undo2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { DiffBlock } from "@/components/diff-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockActions, CodeBlockFooter, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Textarea } from "@/components/ui/textarea";
import type { MemoryUpdate } from "../api.ts";

const COLLAPSE_AFTER_LINES = 8;

export interface MemoryUpdateCardProps {
	update: MemoryUpdate;
	/** Start directly in inline edit mode (used by stories and tests). */
	defaultEditing?: boolean;
	onEdit: (nextText: string) => Promise<string | undefined>;
	onRevert: () => Promise<string | undefined>;
	onRestore: () => Promise<string | undefined>;
	onOpenFull?: () => void;
}

/**
 * Top-level inline surface rendered in the owner's conversation whenever the agent updates
 * `MEMORY.md`, reusing `DiffBlock` for the diff view, the same `CodeBlock` frame for inline
 * editing, and stock `Marker` (matching `UndoNote`) when undone.
 */
export function MemoryUpdateCard({ update, defaultEditing = false, onEdit, onRevert, onRestore, onOpenFull }: MemoryUpdateCardProps) {
	const [editing, setEditing] = useState(defaultEditing);
	const [draft, setDraft] = useState(update.snippetAfter);
	const [expanded, setExpanded] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		if (!editing) setDraft(update.snippetAfter);
	}, [editing, update.snippetAfter]);

	const run = async (fn: () => Promise<string | undefined>, onSuccess?: () => void) => {
		setBusy(true);
		setError(undefined);
		try {
			const problem = await fn();
			if (problem) setError(problem);
			else onSuccess?.();
		} finally {
			setBusy(false);
		}
	};

	if (update.state === "reverted" && !editing) {
		return (
			<div className="flex flex-col gap-1.5" data-item="memory" data-state="reverted">
				<Marker data-slot="memory-reverted" className="select-text">
					<MarkerIcon>
						<Undo2Icon />
					</MarkerIcon>
					<MarkerContent className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
						<span>
							Memory update undone · <code className="font-mono text-xs">MEMORY.md</code>
						</span>
						<Button
							variant="outline"
							size="xs"
							disabled={busy}
							data-action="memory-redo"
							onClick={() => void run(onRestore)}
						>
							<RotateCcwIcon data-icon="inline-start" />
							Restore
						</Button>
						{onOpenFull && error ? (
							<Button variant="ghost" size="xs" onClick={onOpenFull}>
								<ExternalLinkIcon data-icon="inline-start" />
								Full file
							</Button>
						) : null}
					</MarkerContent>
				</Marker>
				{error ? <p className="ps-6 text-xs text-destructive">{error}</p> : null}
			</div>
		);
	}

	if (editing) {
		const save = () => void run(() => onEdit(draft), () => setEditing(false));
		const cancel = () => {
			setEditing(false);
			setError(undefined);
			setDraft(update.snippetAfter);
		};
		return (
			<CodeBlock data-item="memory" data-slot="memory-editing" data-state="editing">
				<CodeBlockHeader className="flex-wrap gap-y-1.5">
					<CodeBlockTitle className="flex items-center gap-1.5">
						<BrainIcon className="size-3.5 shrink-0 text-primary" />
						<span>Edit memory</span>
						<span className="font-mono text-xs font-normal text-muted-foreground">MEMORY.md</span>
					</CodeBlockTitle>
					{onOpenFull ? (
						<CodeBlockActions>
							<Button variant="ghost" size="xs" className="text-muted-foreground" data-action="memory-open-full" onClick={onOpenFull}>
								<ExternalLinkIcon data-icon="inline-start" />
								Full file
							</Button>
						</CodeBlockActions>
					) : null}
				</CodeBlockHeader>
				<div className="flex flex-col gap-1.5 px-3 pt-2 pb-2.5">
					<Textarea
						aria-label="Memory content in MEMORY.md"
						autoFocus
						disabled={busy}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
								e.preventDefault();
								if (!busy) save();
							} else if (e.key === "Escape") {
								e.preventDefault();
								if (!busy) cancel();
							}
						}}
						rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
						className="min-h-20 resize-y bg-background font-mono text-xs leading-relaxed dark:bg-background"
					/>
					{error ? <p className="text-xs text-destructive">{error}</p> : null}
				</div>
				<CodeBlockFooter className="flex-wrap justify-between border-t border-border/60 pt-2.5">
					<span className="hidden text-xs text-muted-foreground sm:inline">
						{update.wholeFile ? (
							<>
								Edits <code className="font-mono">MEMORY.md</code>
							</>
						) : (
							<>
								Edits only this entry in <code className="font-mono">MEMORY.md</code>
							</>
						)}
					</span>
					<div className="ms-auto flex items-center gap-1.5">
						<Button variant="ghost" size="xs" disabled={busy} data-action="memory-edit-cancel" onClick={cancel}>
							Cancel
						</Button>
						<Button variant="default" size="xs" disabled={busy} data-action="memory-edit-save" onClick={save}>
							<CheckIcon data-icon="inline-start" />
							Save
						</Button>
					</div>
				</CodeBlockFooter>
			</CodeBlock>
		);
	}

	const allLines = update.diff.split("\n");
	const collapsible = allLines.length > COLLAPSE_AFTER_LINES;
	const shownDiff = collapsible && !expanded ? allLines.slice(0, COLLAPSE_AFTER_LINES).join("\n") : update.diff;

	const footer =
		collapsible || error ? (
			<>
				{error ? (
					<div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
						<span>{error}</span>
						{onOpenFull ? (
							<Button variant="ghost" size="xs" onClick={onOpenFull}>
								<ExternalLinkIcon data-icon="inline-start" />
								Full file
							</Button>
						) : null}
					</div>
				) : (
					<span />
				)}
				{collapsible ? (
					<Button variant="ghost" size="xs" className="ms-auto text-muted-foreground" onClick={() => setExpanded((v) => !v)}>
						{expanded ? (
							<>
								<ChevronUpIcon data-icon="inline-start" />
								Show less
							</>
						) : (
							<>
								<ChevronDownIcon data-icon="inline-start" />
								Show all {allLines.length} lines
							</>
						)}
					</Button>
				) : null}
			</>
		) : undefined;

	return (
		<DiffBlock
			data-item="memory"
			data-slot="memory-update"
			data-state={update.state}
			text={shownDiff}
			wrap
			headerClassName="flex-wrap gap-y-1.5"
			title={
				<>
					<BrainIcon className="size-3.5 shrink-0 text-primary" />
					<span>Memory updated</span>
					<span className="font-mono text-xs font-normal text-muted-foreground">MEMORY.md</span>
					{update.state === "edited" ? (
						<Badge variant="secondary" className="font-normal">
							Edited
						</Badge>
					) : null}
					<span className="inline-flex items-center gap-1 font-mono text-xs font-normal tabular-nums">
						{update.added > 0 ? <span className="text-add">+{update.added}</span> : null}
						{update.removed > 0 ? <span className="text-del">−{update.removed}</span> : null}
					</span>
				</>
			}
			actions={
				<>
					<Button
						variant="outline"
						size="xs"
						disabled={busy}
						data-action="memory-edit"
						onClick={() => {
							setError(undefined);
							setDraft(update.snippetAfter);
							setEditing(true);
						}}
					>
						<PencilIcon data-icon="inline-start" />
						Edit
					</Button>
					<Button
						variant="ghost"
						size="xs"
						disabled={busy}
						data-action="memory-undo"
						onClick={() => void run(onRevert)}
					>
						<Undo2Icon data-icon="inline-start" />
						Undo
					</Button>
				</>
			}
			footer={footer}
		/>
	);
}
