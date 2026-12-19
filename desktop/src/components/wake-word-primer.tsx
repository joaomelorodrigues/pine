import { MicIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";

export interface WakeWordPrimerBarProps {
	phraseLabel?: string;
	sizeLabel?: string;
	downloading?: boolean;
	starting?: boolean;
	progress?: number;
	error?: string;
	onEnable: () => void;
	onCancel?: () => void;
	onDismiss: () => void;
}

/**
 * One-time non-blocking strip shown above the composer after the owner uses dictation while
 * wake-word listening is off and not yet installed, letting them enable "Hey Pine" in one click.
 */
export function WakeWordPrimerBar({
	phraseLabel = "Hey Pine",
	sizeLabel = "31 MB",
	downloading = false,
	starting = false,
	progress = 0,
	error,
	onEnable,
	onCancel,
	onDismiss,
}: WakeWordPrimerBarProps) {
	const pct = Math.max(0, Math.min(99, Math.round(progress * 100)));
	return (
		<Item variant="outline" size="xs" data-wake-word-primer="" className="@container/nudge bg-card">
			<ItemMedia variant="icon">
				<MicIcon />
			</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="line-clamp-none w-full min-w-0 font-normal text-muted-foreground">
					<span className="wrap-anywhere">
						{error
							? `Could not enable "${phraseLabel}": ${error}`
							: downloading
								? `Downloading "${phraseLabel}" (${sizeLabel}) for on-device wake word…`
								: `Start dictation hands-free? Turn on "${phraseLabel}" on-device (${sizeLabel}).`}
					</span>
				</ItemTitle>
			</ItemContent>
			<ItemActions className="min-w-0 max-w-full justify-end @max-lg/nudge:basis-full">
				{downloading ? (
					<>
						<Button variant="outline" size="sm" disabled>
							<Spinner data-icon="inline-start" />
							{pct}%
						</Button>
						{onCancel ? (
							<Button variant="ghost" size="sm" onClick={onCancel}>
								Cancel
							</Button>
						) : null}
					</>
				) : (
					<>
						<Button variant="outline" size="sm" disabled={starting} onClick={onEnable}>
							{starting ? <Spinner data-icon="inline-start" /> : null}
							Turn on
						</Button>
						<Button variant="ghost" size="icon-sm" disabled={starting} aria-label="Dismiss wake word suggestion" onClick={onDismiss}>
							<XIcon />
						</Button>
					</>
				)}
			</ItemActions>
		</Item>
	);
}
