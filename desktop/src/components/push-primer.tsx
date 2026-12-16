import { BellIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";

export interface PushPrimerBarProps {
	platform: "android" | "ios";
	busy?: boolean;
	onEnable: () => void;
	onDismiss: () => void;
}

/**
 * One-time non-blocking opt-in strip shown on mobile after connecting so the owner
 * can enable E2E push alerts and Live Updates / Live Activities in context.
 */
export function PushPrimerBar({ platform, busy, onEnable, onDismiss }: PushPrimerBarProps) {
	return (
		<Item variant="outline" size="xs" data-push-primer={platform} className="@container/nudge bg-card">
			<ItemMedia variant="icon">
				<BellIcon />
			</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="line-clamp-none w-full min-w-0 font-normal text-muted-foreground">
					<span className="wrap-anywhere">
						{platform === "ios"
							? "Turn on notifications for approvals, questions, and Live Activities."
							: "Turn on notifications for approvals, questions, and live progress."}
					</span>
				</ItemTitle>
			</ItemContent>
			<ItemActions className="min-w-0 max-w-full justify-end @max-lg/nudge:basis-full">
				<Button variant="outline" size="sm" disabled={busy} onClick={onEnable}>
					{busy ? <Spinner data-icon="inline-start" /> : null}
					Turn on
				</Button>
				<Button variant="ghost" size="icon-sm" disabled={busy} aria-label="Dismiss notification suggestion" onClick={onDismiss}>
					<XIcon />
				</Button>
			</ItemActions>
		</Item>
	);
}
