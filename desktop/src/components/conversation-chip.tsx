import { AtSignIcon, MessageSquareIcon, XIcon } from "lucide-react";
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
	/** Composer callout action: adds an `@` button in `AttachmentActions` that inserts a mention into the prompt. */
	onCallout?: (event: MouseEvent<HTMLButtonElement>) => void;
	/** Display token inserted by `onCallout` (for accessible labeling and tooltip). */
	calloutToken?: string;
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
 * agent metadata, an optional remove button in the composer, and a lazy hover preview card.
 */
export function ConversationChip({
	reference,
	title,
	last,
	preview,
	attention,
	metadata,
	onPreview,
	onCallout,
	calloutToken,
	onOpen,
	onRemove,
	showPreview = true,
	className,
}: ConversationChipProps) {
	const canHover = useCanHover();
	const label = title?.trim() || reference.title?.trim() || reference.session;
	const meta = reference.agent;
	const activityAt = preview?.last ?? last ?? reference.last;
	const metaLine = [reference.agent, activityAt ? `Last message ${ago(activityAt)}` : undefined].filter(Boolean).join(" · ");

	const trigger = (
		<AttachmentTrigger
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
			{onCallout || onRemove ? (
				<AttachmentActions>
					{onCallout ? (
						<HoverTooltip>
							<TooltipTrigger
								render={
									<AttachmentAction
										onMouseDown={(e) => e.preventDefault()}
										onClick={onCallout}
										data-action="callout"
										aria-label={`Mention ${calloutToken || label} in the message`}
									/>
								}
							>
								<AtSignIcon />
							</TooltipTrigger>
							<TooltipContent>Insert {calloutToken || label} into the message</TooltipContent>
						</HoverTooltip>
					) : null}
					{onRemove ? (
						<HoverTooltip>
							<TooltipTrigger render={<AttachmentAction onClick={onRemove} data-action="remove" aria-label={`Remove reference ${label}`} />}><XIcon /></TooltipTrigger>
							<TooltipContent>Remove reference</TooltipContent>
						</HoverTooltip>
					) : null}
				</AttachmentActions>
			) : null}
		</Attachment>
	);
}
