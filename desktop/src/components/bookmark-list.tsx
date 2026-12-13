import { BookmarkIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { ScrollContent } from "@/components/scroll-content";
import { ScrollArea } from "@/components/ui/scroll-area";
import { opening } from "@/components/quote-chip";

export type BookmarkRow = { id: string; text: string };

export function BookmarkList<T extends BookmarkRow>({ bookmarks, onOpen, onRemove, defaultOpen }: { bookmarks: T[]; onOpen: (bookmark: T) => void; onRemove: (bookmark: T) => void; defaultOpen?: boolean }) {
	const [open, setOpen] = useState(Boolean(defaultOpen));
	if (!bookmarks.length) return null;
	const label = `${bookmarks.length} bookmark${bookmarks.length === 1 ? "" : "s"}`;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger render={<Button variant="ghost" size="xs" data-slot="bookmarks-button" aria-label={`${label} in this conversation`} title={`${label} in this conversation`} />}>
				<BookmarkIcon data-icon="inline-start" />
				<Badge variant="secondary">{bookmarks.length}</Badge>
			</PopoverTrigger>
			<PopoverContent align="end" className="max-h-(--available-height) w-80 max-w-(--available-width) gap-1 p-1.5" data-slot="bookmark-list">
				<PopoverHeader className="px-2.5 py-1.5">
					<PopoverDescription>{label}</PopoverDescription>
				</PopoverHeader>
				<ScrollArea className="flex max-h-80 min-h-0 min-w-0 flex-col">
					<ScrollContent>
						{/* A row does two things, go to the bookmark and remove it: two buttons side by side, since a stock Item
						    drawn as a button cannot hold the second one (no button inside a button). */}
						<ul className="flex flex-col gap-0.5">
							{bookmarks.map((b) => (
								<li key={b.id} data-slot="bookmark-row" className="flex items-start gap-1 pr-1">
									<button type="button" data-action-row className="min-w-0 flex-1 cursor-pointer rounded-md px-2.5 py-1.5 text-left text-sm leading-snug outline-none" aria-label={`Go to the bookmark: ${opening(b.text)}`} onClick={() => (setOpen(false), onOpen(b))}>
										<span className="line-clamp-2 break-words">{b.text.replace(/\s+/g, " ").trim()}</span>
									</button>
									<div className="pt-1">
										<Button variant="ghost" size="icon-xs" aria-label={`Remove the bookmark: ${opening(b.text)}`} title="Remove bookmark" onClick={() => onRemove(b)}>
											<XIcon />
										</Button>
									</div>
								</li>
							))}
						</ul>
					</ScrollContent>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
