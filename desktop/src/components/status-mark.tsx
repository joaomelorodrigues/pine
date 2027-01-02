import type { ComponentProps } from "react";
import { ClockIcon, PencilLineIcon, SquareTerminalIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Pulse } from "@/components/pulse";
import { cn } from "@/lib/utils";
import { type Standing, STANDING_WORD } from "../standing.ts";

/**
 * What a side-bar line or a tab calls for, as every one draws it: one round mark in the same square box for every
 * state, centred, so that marks line up in any column. Where the owner is waited for, an amber `!` disc; where
 * the last run failed, a destructive red cross; where an agent works, the pulse; where it waits for a slot, a
 * clock; where something is new, a dot; where the owner left an unsent draft, a sky-blue pencil; where only a
 * background command runs, a mint square terminal icon. Nothing when it calls for nothing.
 */
export function StatusMark({ standing, className, ...props }: { standing?: Standing } & ComponentProps<"span">) {
	if (!standing) return null;
	return (
		<span data-slot="status-mark" data-standing={standing} className={cn("grid size-4 shrink-0 place-items-center", className)} {...props}>
			{standing === "waits" ? <Badge aria-label={STANDING_WORD.waits} className="size-4 bg-warn p-0 text-on-warn">!</Badge>
				: standing === "failed" ? <Badge variant="destructive" aria-label={STANDING_WORD.failed} className="size-4 p-0"><XIcon /></Badge>
				: standing === "working" ? <Pulse label={STANDING_WORD.working} />
				: standing === "queued" ? <ClockIcon aria-label={STANDING_WORD.queued} className="size-3.5 shrink-0 text-muted-foreground" />
				: standing === "draft" ? <PencilLineIcon aria-label={STANDING_WORD.draft} className="size-3.5 shrink-0 text-info" />
				: standing === "background" ? <SquareTerminalIcon aria-label={STANDING_WORD.background} className="size-3.5 shrink-0 text-add" />
				: <Badge aria-label={STANDING_WORD.unread} className="size-2 p-0" />}
		</span>
	);
}
