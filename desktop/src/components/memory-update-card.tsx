import { BrainIcon, CheckIcon, ChevronRightIcon, ExternalLinkIcon, FileTextIcon, type LucideIcon, PencilIcon, RotateCcwIcon, SparklesIcon, Undo2Icon, UserIcon, WrenchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { DiffBlock } from "@/components/diff-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockActions, CodeBlockFooter, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { MemoryUpdate } from "../api.ts";

interface InstructionPresentation {
	icon: LucideIcon;
	updatedLabel: string;
	editLabel: string;
	undoneLabel: string;
}

function instructionPresentation(file: string, scope: "workspace" | "shared"): InstructionPresentation {
	if (scope === "shared") {
		if (file === "USER.md") return { icon: UserIcon, updatedLabel: "User profile updated", editLabel: "Edit user profile", undoneLabel: "User profile update undone" };
		if (file === "TOOLS.md") return { icon: WrenchIcon, updatedLabel: "Shared tooling updated", editLabel: "Edit shared tooling", undoneLabel: "Shared tooling update undone" };
		return { icon: FileTextIcon, updatedLabel: "Shared instructions updated", editLabel: "Edit shared instructions", undoneLabel: "Shared instructions update undone" };
	}
	if (file === "AGENTS.md") return { icon: FileTextIcon, updatedLabel: "Instructions updated", editLabel: "Edit instructions", undoneLabel: "Instructions update undone" };
	if (file === "SOUL.md") return { icon: SparklesIcon, updatedLabel: "Soul updated", editLabel: "Edit soul", undoneLabel: "Soul update undone" };
	if (file === "TOOLS.md") return { icon: WrenchIcon, updatedLabel: "Tooling updated", editLabel: "Edit tooling", undoneLabel: "Tooling update undone" };
	return { icon: BrainIcon, updatedLabel: "Memory updated", editLabel: "Edit memory", undoneLabel: "Memory update undone" };
}

export interface MemoryUpdateCardProps {
	update: MemoryUpdate;
	/** Start directly in inline edit mode (used by stories and tests). */
	defaultEditing?: boolean;
	/** Start with the diff open (used by stories). */
	defaultOpen?: boolean;
	onEdit: (nextText: string) => Promise<string | undefined>;
	onRevert: () => Promise<string | undefined>;
	onRestore: () => Promise<string | undefined>;
	onOpenFull?: () => void;
}

/**
 * Top-level inline surface rendered in the owner's conversation whenever the agent updates any of
 * its instruction `.md` files (`MEMORY.md`, `AGENTS.md`, `SOUL.md`, `TOOLS.md`, or shared home
 * files), reusing `DiffBlock` for the diff view, the same `CodeBlock` frame for inline editing,
 * and stock `Marker` (matching `UndoNote`) when undone.
 */
export function MemoryUpdateCard({ update, defaultEditing = false, defaultOpen = false, onEdit, onRevert, onRestore, onOpenFull }: MemoryUpdateCardProps) {
	const file = update.file ?? "MEMORY.md";
	const scope = update.scope ?? "workspace";
	const meta = instructionPresentation(file, scope);
	const Icon = meta.icon;

	const [editing, setEditing] = useState(defaultEditing);
	const [draft, setDraft] = useState(update.snippetAfter);
	const [open, setOpen] = useState(defaultOpen);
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
			<div className="flex flex-col gap-1.5" data-item="memory" data-file={file} data-scope={scope} data-state="reverted">
				<Marker data-slot="memory-reverted" className="select-text">
					<MarkerIcon>
						<Undo2Icon />
					</MarkerIcon>
					<MarkerContent className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
						<span>
							{meta.undoneLabel} · <code className="font-mono text-xs">{file}</code>
						</span>
						{scope === "shared" ? (
							<Badge variant="secondary" className="font-normal">
								All agents
							</Badge>
						) : null}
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
			<CodeBlock data-item="memory" data-file={file} data-scope={scope} data-state="editing">
				<CodeBlockHeader className="flex-wrap gap-y-1.5">
					<CodeBlockTitle className="flex items-center gap-1.5">
						<Icon className="size-3.5 shrink-0 text-primary" />
						<span>{meta.editLabel}</span>
						<span className="font-mono text-xs font-normal text-muted-foreground">{file}</span>
						{scope === "shared" ? (
							<Badge variant="secondary" className="font-normal">
								All agents
							</Badge>
						) : null}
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
						aria-label={`Content in ${file}`}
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
								Edits <code className="font-mono">{file}</code>
							</>
						) : (
							<>
								Edits only this entry in <code className="font-mono">{file}</code>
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

	const footer = error ? (
		<div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
			<span>{error}</span>
			{onOpenFull ? (
				<Button variant="ghost" size="xs" onClick={onOpenFull}>
					<ExternalLinkIcon data-icon="inline-start" />
					Full file
				</Button>
			) : null}
		</div>
	) : undefined;

	return (
		<Collapsible open={open} onOpenChange={setOpen} className="w-full">
			<DiffBlock
				data-item="memory"
				data-file={file}
				data-scope={scope}
				data-state={update.state}
				text={update.diff}
				wrap
				wrapContent={(content) => <CollapsibleContent>{content}</CollapsibleContent>}
				headerClassName={cn("flex-wrap gap-y-1.5 px-1.5", !open && !error && "pb-1.5", open && "pt-2")}
				title={
					<CollapsibleTrigger
						render={
							<button
								type="button"
								data-action-row=""
								data-action="memory-toggle"
								className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left"
							/>
						}
					>
						<ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
						<Icon className="size-3.5 shrink-0 text-primary" />
						<span>{meta.updatedLabel}</span>
						<span className="font-mono text-xs font-normal text-muted-foreground">{file}</span>
						{scope === "shared" ? (
							<Badge variant="secondary" className="font-normal">
								All agents
							</Badge>
						) : null}
						{update.state === "edited" ? (
							<Badge variant="secondary" className="font-normal">
								Edited
							</Badge>
						) : null}
						<span className="inline-flex items-center gap-1 font-mono text-xs font-normal tabular-nums">
							{update.added > 0 ? <span className="text-add">+{update.added}</span> : null}
							{update.removed > 0 ? <span className="text-del">−{update.removed}</span> : null}
						</span>
					</CollapsibleTrigger>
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
		</Collapsible>
	);
}
