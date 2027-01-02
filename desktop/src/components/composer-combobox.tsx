// Shared Base UI Combobox suggestion list, types, and caret-focus helper used by both
// `Composer` (local chats) and `LiveShareComposer` (P2P guest rooms).
import { CircleCheckIcon, CircleHelpIcon, CircleIcon, CircleXIcon, ClipboardListIcon, LayoutTemplateIcon, MessageSquareIcon, StickyNoteIcon } from "lucide-react";
import type * as React from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { Pulse } from "@/components/pulse";
import { ComboboxContent, ComboboxGroup, ComboboxItem, ComboboxLabel, ComboboxList, ComboboxSeparator } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";
import type { SentDesignChip, SentReference } from "../model.ts";

export interface ComposerSuggestion {
	value: string;
	label: string;
	about?: string;
	/** Namespace step ending in `:` (`/skill:`, `/skill:<pack>:`): inserts without a trailing space and opens the next level. */
	submenu?: boolean;
	/** `@` completion group: `"agent"`, `"board"`, `"board-item"`, `"design"`, `"conversation"`, or `"file"`. */
	group?: "agent" | "board" | "board-item" | "design" | "conversation" | "file";
	/** Target participant agent when `group === "agent"`. */
	agentItem?: {
		id: string;
		handle?: string;
		color?: string;
		initials?: string;
		main?: boolean;
		remote?: boolean;
		grantId?: string;
		hostName?: string;
		online?: boolean;
	};
	/** Inline `@board` / `@board:<name>` token when `group === "board"`. */
	boardToken?: string;
	/** Target board item when `group === "board-item"`. */
	boardItem?: {
		id: number;
		boardName: string;
		kind: "task" | "note";
		state?: "open" | "taken" | "done" | "failed" | "blocked";
		token: string;
	};
	/** Target reference when `group === "conversation"`. */
	ref?: SentReference;
	/** Target Design frame when `group === "design"`. */
	designRef?: SentDesignChip;
	/** Disabled suggestion (e.g. incognito `~u` conversation or offline remote agent). */
	disabled?: boolean;
}

/** A key event that went through Base UI: `preventBaseUIHandler` keeps the combobox's own handling out of it. */
export type ComposerListKeyEvent = React.KeyboardEvent<HTMLTextAreaElement> & { preventBaseUIHandler: () => void };

export function BoardMentionItemIcon({ item }: { item: NonNullable<ComposerSuggestion["boardItem"]> }) {
	if (item.kind === "note") return <StickyNoteIcon className="size-3.5 shrink-0 text-muted-foreground" />;
	if (item.state === "taken") return <Pulse label="In progress" className="size-2 shrink-0 bg-primary" />;
	if (item.state === "done") return <CircleCheckIcon className="size-3.5 shrink-0 text-primary" />;
	if (item.state === "failed") return <CircleXIcon className="size-3.5 shrink-0 text-destructive" />;
	if (item.state === "blocked") return <CircleHelpIcon className="size-3.5 shrink-0 text-warn" />;
	return <CircleIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

/**
 * Place focus and caret at `pos` immediately after mutating the textarea value, and re-apply
 * on the next animation frame in case a closing popup steals or shifts selection.
 */
export function focusTextareaAt(
	el: HTMLTextAreaElement,
	whole: string,
	pos: number,
	onAtEnd?: (atEnd: boolean) => void,
): void {
	el.value = whole;
	el.focus();
	el.setSelectionRange(pos, pos);
	onAtEnd?.(pos === whole.length);
	requestAnimationFrame(() => {
		if (el.value !== whole) return;
		el.focus();
		el.setSelectionRange(pos, pos);
	});
}

/** Grouped Base UI `ComboboxContent` popup shared across local and live-share composers. */
export function ComposerSuggestionContent({
	items,
	kind,
	anchor,
}: {
	items: readonly ComposerSuggestion[];
	kind?: "slash" | "skill" | "file";
	anchor: React.RefObject<HTMLDivElement | null>;
}) {
	return (
		<ComboboxContent side="top" anchor={anchor}>
			<ComboboxList>
				{kind === "file" ? (
					(() => {
						const agentItems = items.filter((s) => s.group === "agent");
						const boardItems = items.filter((s) => s.group === "board");
						const boardEntryItems = items.filter((s) => s.group === "board-item");
						const fileItems = items.filter(
							(s) => s.group !== "agent" && s.group !== "board" && s.group !== "board-item" && s.group !== "conversation" && s.group !== "design",
						);
						const designItems = items.filter((s) => s.group === "design");
						const convItems = items.filter((s) => s.group === "conversation");
						let idx = 0;
						return (
							<>
								{agentItems.length ? (
									<ComboboxGroup data-group="agents">
										<ComboboxLabel>Agents</ComboboxLabel>
										{agentItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++} disabled={s.disabled} className="gap-2">
												{s.agentItem ? <AgentAvatar agent={s.agentItem} size="xs" className={s.agentItem.remote ? "ring-1 ring-border/70" : undefined} /> : null}
												{s.agentItem?.remote ? (
													<span
														className={cn("size-1.5 shrink-0 rounded-full", s.agentItem.online === false ? "bg-muted-foreground/45" : "bg-add")}
														aria-hidden="true"
													/>
												) : null}
												<span data-part="label" className="shrink-0 whitespace-nowrap font-medium">@{s.label}</span>
												{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
								{agentItems.length && (boardItems.length || boardEntryItems.length || fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
								{boardItems.length ? (
									<ComboboxGroup data-group="boards">
										<ComboboxLabel>Boards</ComboboxLabel>
										{boardItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++} className="gap-2">
												<ClipboardListIcon className="size-3.5 shrink-0 text-primary" />
												<span data-part="label" className="shrink-0 whitespace-nowrap font-medium">@{s.label}</span>
												{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
								{boardItems.length && (boardEntryItems.length || fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
								{boardEntryItems.length ? (
									<ComboboxGroup data-group="board-items">
										<ComboboxLabel>Board items</ComboboxLabel>
										{boardEntryItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++} className="gap-2">
												{s.boardItem ? <BoardMentionItemIcon item={s.boardItem} /> : null}
												<span data-part="label" className="shrink-0 whitespace-nowrap font-mono font-medium">@{s.label}</span>
												{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
								{boardEntryItems.length && (fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
								{fileItems.length ? (
									<ComboboxGroup data-group="files">
										<ComboboxLabel>Files</ComboboxLabel>
										{fileItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++}>
												<span data-part="label" className="min-w-0 max-w-full shrink-0 font-mono wrap-anywhere">{s.label}</span>
												{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
								{fileItems.length && (designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
								{designItems.length ? (
									<ComboboxGroup data-group="designs">
										<ComboboxLabel>Designs</ComboboxLabel>
										{designItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++}>
												<LayoutTemplateIcon className="size-3.5 shrink-0 text-primary" />
												<span data-part="label" className="min-w-0 shrink truncate font-medium">{s.label}</span>
												{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
								{designItems.length && convItems.length ? <ComboboxSeparator /> : null}
								{convItems.length ? (
									<ComboboxGroup data-group="conversations">
										<ComboboxLabel>Conversations</ComboboxLabel>
										{convItems.map((s) => (
											<ComboboxItem key={s.value} value={s} index={idx++} disabled={s.disabled}>
												<MessageSquareIcon className={cn("size-3.5 shrink-0", s.disabled ? "text-muted-foreground" : "text-info")} />
												<span data-part="label" className="min-w-0 shrink truncate font-medium">{s.label}</span>
												{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								) : null}
							</>
						);
					})()
				) : (
					<ComboboxGroup>
						{kind === "skill" ? <ComboboxLabel>Skills</ComboboxLabel> : null}
						{items.map((s, i) => (
							<ComboboxItem key={s.value} value={s} index={i}>
								<span data-part="label" className="min-w-0 max-w-full shrink-0 font-mono wrap-anywhere">{s.label}</span>
								{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
							</ComboboxItem>
						))}
					</ComboboxGroup>
				)}
			</ComboboxList>
		</ComboboxContent>
	);
}
