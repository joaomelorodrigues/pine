import { MessageSquareIcon, XIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { ConversationPreview, PREVIEW_POPOVER_CLASS } from "@/components/conversation-preview";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ConversationPreviewData, PreviewAttentionItem, PreviewMetadata } from "../conversation-preview.ts";
import type { SentReference } from "../model.ts";
import { ago } from "../text.ts";

export interface ConversationChipProps {
	reference: SentReference;
	/** Resolved live title when known (falls back to `reference.title` or `reference.session`). */
	title?: string;
	/** Resolved live group when known (falls back to `reference.group`). */
	group?: string;
	/** Resolved live last-activity timestamp when known (falls back to `reference.last`). */
	last?: number;
	/** Cached or live conversation preview data for the unified `<ConversationPreview />`. */
	preview?: ConversationPreviewData;
	/** Live attention items for the referenced conversation. */
	attention?: readonly PreviewAttentionItem[];
	/** Non-redundant footer metadata for the referenced conversation. */
	metadata?: PreviewMetadata;
	/** Called when the hover card opens so the caller can lazily fetch the conversation preview. */
	onPreview?: () => void;
	/** Click action: opens the referenced conversation in a tab. */
	onOpen?: (event: MouseEvent<HTMLButtonElement>) => void;
	/** Remove action (shown in composer, omitted in sent transcript messages). */
	onRemove?: () => void;
	/** Show the hover preview card (enabled on sent transcript messages and optionally composer). */
	showPreview?: boolean;
	className?: string;
}

/**
 * A referenced Pine conversation chip composed from stock shadcn `Attachment` + `HoverCard` + unified
 * `<ConversationPreview />`. Shows a subtle sky (`--info`) conversation icon, truncated title,
 * `<agent> · <group>` metadata, an optional remove button in the composer, and a lazy hover preview card.
 */
export function ConversationChip({
	reference,
	title,
	group,
	last,
	preview,
	attention,
	metadata,
	onPreview,
	onOpen,
	onRemove,
	showPreview = true,
	className,
}: ConversationChipProps) {
	const canHover = useCanHover();
	const label = title?.trim() || reference.title?.trim() || reference.session;
	const resolvedGroup = group?.trim() || reference.group?.trim();
	const meta = resolvedGroup ? `${reference.agent} · ${resolvedGroup}` : reference.agent;
	const activityAt = preview?.last ?? last ?? reference.last;
	const metaLine = [reference.agent, resolvedGroup, activityAt ? `Last message ${ago(activityAt)}` : undefined].filter(Boolean).join(" · ");

	const trigger = (
		<AttachmentTrigger
			onMouseDown={(e) => e.preventDefault()}
			onClick={onOpen}
			data-action="open"
			aria-label={onOpen ? `Open referenced conversation: ${label} (${meta})` : `Referenced conversation: ${label} (${meta})`}
		/>
	);

	return (
		<Attachment
			size="sm"
			data-slot="conversation-chip"
			data-agent={reference.agent}
			data-session={reference.session}
			className={cn("max-w-[min(18rem,100%)] min-w-0", className)}
		>
			{showPreview && canHover ? (
				<HoverCard onOpenChange={(open) => void (open && onPreview?.())}>
					<HoverCardTrigger delay={350} closeDelay={80} render={trigger} />
					<HoverCardContent
						side="top"
						align="start"
						className={cn("ring-0", PREVIEW_POPOVER_CLASS)}
					>
						<ConversationPreview
							header={{ title: label, meta: metaLine }}
							data={preview}
							attention={attention}
							metadata={metadata}
						/>
					</HoverCardContent>
				</HoverCard>
			) : (
				trigger
			)}
			<AttachmentMedia className="bg-info/15 text-info">
				<MessageSquareIcon />
			</AttachmentMedia>
			<AttachmentContent>
				<AttachmentTitle>{label}</AttachmentTitle>
				<AttachmentDescription>{meta}</AttachmentDescription>
			</AttachmentContent>
			{onRemove ? (
				<AttachmentActions>
					<HoverTooltip>
						<TooltipTrigger render={<AttachmentAction onClick={onRemove} data-action="remove" aria-label={`Remove reference ${label}`} />}><XIcon /></TooltipTrigger>
						<TooltipContent>Remove reference</TooltipContent>
					</HoverTooltip>
				</AttachmentActions>
			) : null}
		</Attachment>
	);
}
