import { DownloadIcon, Volume2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";

export interface VoiceModelPrimerBarProps {
	packName?: string;
	sizeLabel?: string;
	downloading?: boolean;
	progress?: number;
	error?: string;
	onDownload: () => void;
	onCancel?: () => void;
	onDismiss: () => void;
}

/**
 * One-time non-blocking strip shown above the composer when Read Aloud starts on System TTS
 * with no neural voice pack installed, letting the owner download Supertonic 3 in one click.
 */
export function VoiceModelPrimerBar({
	packName = "Supertonic 3",
	sizeLabel = "123 MB",
	downloading = false,
	progress = 0,
	error,
	onDownload,
	onCancel,
	onDismiss,
}: VoiceModelPrimerBarProps) {
	const pct = Math.max(0, Math.min(99, Math.round(progress * 100)));
	return (
		<Item variant="outline" size="xs" data-voice-model-primer="" className="@container/nudge bg-card">
			<ItemMedia variant="icon">
				<Volume2Icon />
			</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="line-clamp-none w-full min-w-0 font-normal text-muted-foreground">
					<span className="wrap-anywhere">
						{error
							? `Could not download ${packName}: ${error}`
							: downloading
								? `Downloading ${packName} (${sizeLabel}) for natural offline speech…`
								: `Switch to a natural offline voice? Download ${packName} (${sizeLabel}).`}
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
						<Button variant="outline" size="sm" onClick={onDownload}>
							<DownloadIcon data-icon="inline-start" />
							Download
						</Button>
						<Button variant="ghost" size="icon-sm" aria-label="Dismiss offline voice suggestion" onClick={onDismiss}>
							<XIcon />
						</Button>
					</>
				)}
			</ItemActions>
		</Item>
	);
}
