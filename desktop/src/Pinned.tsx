// The Pinned tab of the panel: the messages the owner pinned with this agent, from all its conversations.
// They are the agent's (src/pins.ts): one whose conversation is gone is still here, in full.
import { ArrowUpRightIcon, CopyIcon, PinIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { ConfirmButton } from "@/components/confirm-dialog";
import { HoverTooltip } from "@/components/hover-tooltip";
import { ScrollContent } from "@/components/scroll-content";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { PinnedMessage } from "../../src/pins.ts";
import { Markdown } from "./markdown.tsx";
import { store, useModel } from "./model.ts";
import { ago } from "./text.ts";
import { useLoad } from "./use-load.ts";

/** What is folded at first. By the text and not by its drawn height, so that nothing is cut off without the button. */
const long = (text: string) => text.length > 500 || text.split("\n").length > 8;

function Pin({ agent, pin, chat, onOpen, onUnpin }: { agent: string; pin: PinnedMessage; /** Its conversation's title. */ chat?: string; onOpen: () => void; onUnpin: () => void }) {
	const [open, setOpen] = useState(false);
	const folds = long(pin.text);
	const who = pin.part === "answer" ? agent : "You";
	return (
		<li data-slot="pinned-message" className="flex min-w-0 flex-col gap-1.5 rounded-lg border px-3 py-2.5">
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1 text-xs text-muted-foreground">
					<p className="truncate"><span className="font-medium text-foreground">{who}</span> · <time dateTime={new Date(pin.at).toISOString()} title={new Date(pin.at).toLocaleString()}>{ago(pin.at)}</time>{pin.excerpt ? " · Excerpt" : null}</p>
					<p className="truncate" title={chat}>{chat ?? "No longer in a conversation"}</p>
				</div>
				<div className="flex shrink-0 text-muted-foreground">
					{pin.session ? (
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Go to the message" onClick={onOpen} />}><ArrowUpRightIcon /></TooltipTrigger>
							<TooltipContent>Go to the message</TooltipContent>
						</HoverTooltip>
					) : null}
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Copy the message" onClick={() => void navigator.clipboard.writeText(pin.text).then(() => store.flash("Copied the message.", "good"), () => store.flash("Could not copy the message.", "warn"))} />}><CopyIcon /></TooltipTrigger>
						<TooltipContent>Copy</TooltipContent>
					</HoverTooltip>
					{pin.session ? (
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Remove the pin" onClick={onUnpin} />}><Trash2Icon /></TooltipTrigger>
							<TooltipContent>Remove pin</TooltipContent>
						</HoverTooltip>
					) : (
						// Nowhere else any more: removing the pin deletes it.
						<ConfirmButton variant="ghost" size="icon-xs" label={<Trash2Icon />} ariaLabel="Remove the pin" title="Remove this pin?" description="It is no longer in this agent's conversations, so it can't be pinned again." confirmLabel="Remove" onConfirm={onUnpin} />
					)}
				</div>
			</div>
			<div className={cn("min-w-0 text-sm wrap-anywhere", folds && !open && "max-h-40 overflow-hidden mask-b-from-70%")} inert={folds && !open}>
				{pin.part === "answer" && !pin.excerpt ? <Markdown text={pin.text} where={{ agent, session: pin.session }} /> : <p className="whitespace-pre-wrap">{pin.text}</p>}
			</div>
			{folds ? <Button variant="ghost" size="xs" className="-ml-2 self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show more"}</Button> : null}
		</li>
	);
}

export function PinnedList({ agent, pins, titleOf, onOpen, onUnpin }: { agent: string; pins: PinnedMessage[]; titleOf: (session: string) => string; onOpen: (pin: PinnedMessage) => void; onUnpin: (pin: PinnedMessage) => void }) {
	if (!pins.length) return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon"><PinIcon /></EmptyMedia>
				<EmptyTitle>No pinned messages</EmptyTitle>
				<EmptyDescription>Choose Pin under a message, or select some of its text. What you pin stays here for {agent}, even when the conversation is deleted.</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
	return (
		<ScrollArea className="flex min-h-0 min-w-0 flex-1 cursor-auto flex-col select-text *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent>
				<ul className="flex flex-col gap-2 p-2.5">
					{pins.map((pin) => <Pin key={pin.id} agent={agent} pin={pin} chat={pin.session && titleOf(pin.session)} onOpen={() => onOpen(pin)} onUnpin={() => onUnpin(pin)} />)}
				</ul>
			</ScrollContent>
		</ScrollArea>
	);
}

export function Pinned({ agent, active }: { agent: string; active: boolean }) {
	useModel(store);
	// Read again each time the tab comes to the front (it stays mounted behind): a chat may be gone since, or a message pinned on another device.
	const read = useLoad(async () => (active ? store.loadPins(agent) : undefined), [agent, active]);
	const pins = store.pinsOf(agent);
	if (!pins.length && read.loading) return null;
	return (
		<>
			{read.error ? <Alert variant="destructive" className="m-2.5 w-auto"><AlertDescription className="wrap-anywhere">{read.error}</AlertDescription></Alert> : null}
			{pins.length || !read.error ? <PinnedList agent={agent} pins={pins} titleOf={(session) => store.titleOf(agent, session)} onOpen={(pin) => void store.showPin(agent, pin.session!, pin)} onUnpin={(pin) => void store.unpinMessage(agent, pin.id)} /> : null}
		</>
	);
}
