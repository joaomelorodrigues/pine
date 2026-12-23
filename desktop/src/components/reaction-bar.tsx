import { CheckIcon, PlusIcon, SmilePlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type PointerEvent, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { groupReactions, isEmoji, type Reaction, type ReactionPart } from "../../../src/reactions.ts";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Default quick-pick reactions shown in the popover. Labels are UI-only; the agent receives the raw emoji. */
export const PREDEFINED_REACTIONS = [
	{ emoji: "👍", label: "Agree" },
	{ emoji: "👎", label: "Disagree" },
	{ emoji: "✅", label: "Done" },
	{ emoji: "🤔", label: "Unsure" },
	{ emoji: "🎉", label: "Celebrate" },
] as const;

export const DEFAULT_REACTION = "👍";
const LAST_REACTION_KEY = "pine.lastReaction";

const lastReactionListeners = new Set<() => void>();
let cachedLastReaction: string | undefined;

function readLastReaction(): string {
	if (cachedLastReaction !== undefined) return cachedLastReaction;
	try {
		const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LAST_REACTION_KEY) : null;
		if (saved && isEmoji(saved)) {
			cachedLastReaction = saved;
			return saved;
		}
	} catch {}
	cachedLastReaction = DEFAULT_REACTION;
	return DEFAULT_REACTION;
}

export function setLastReaction(emoji: string): void {
	if (!isEmoji(emoji)) return;
	cachedLastReaction = emoji;
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(LAST_REACTION_KEY, emoji);
	} catch {}
	for (const fn of lastReactionListeners) fn();
}

function subscribeLastReaction(fn: () => void): () => void {
	lastReactionListeners.add(fn);
	return () => {
		lastReactionListeners.delete(fn);
	};
}

/** Reactive last-used reaction emoji (persisted in localStorage, shared across all messages). */
export function useLastReaction(): string {
	return useSyncExternalStore(subscribeLastReaction, readLastReaction, () => DEFAULT_REACTION);
}

export const reactionLabel = (emoji: string): string =>
	PREDEFINED_REACTIONS.find((r) => r.emoji === emoji)?.label ?? emoji;

// If a tooltip flips above the footer, clear the whole message rather than overlapping its body.
function messageTipOffset(action: RefObject<HTMLElement | null>) {
	return ({ side }: { side: string }) => {
		const el = action.current;
		const message = el?.closest('[data-slot="message"]');
		return side === "top" && el && message ? el.getBoundingClientRect().top - message.getBoundingClientRect().top + 4 : 4;
	};
}

export interface ReactionMarksProps {
	reactions?: readonly Reaction[];
	task: number;
	part: ReactionPart;
	/** Current participant's grantId (guests) or undefined (host). */
	selfBy?: string;
	/** Display label for the host's reaction in shared rooms. */
	hostLabel?: string;
	/** Omit for read-only viewers: reactions render as non-interactive badges. */
	onToggle?: (emoji: string) => void;
}

/**
 * Grouped reaction badges/toggles shown in `MessageFooter` (always visible when non-empty).
 * Interactive for host and `chat` guests (clicking toggles your own reaction); read-only badges for viewers.
 */
export function ReactionMarks({ reactions, task, part, selfBy, hostLabel, onToggle }: ReactionMarksProps) {
	const groups = groupReactions(reactions, task, part, { selfBy, hostLabel });
	if (!groups.length) return null;
	return (
		<div data-slot="reactions" className="inline-flex flex-wrap items-center gap-1">
			{groups.map((g) => (
				<ReactionMarkItem key={g.emoji} group={g} onToggle={onToggle} />
			))}
		</div>
	);
}

function ReactionMarkItem({
	group,
	onToggle,
}: {
	group: { emoji: string; count: number; mine: boolean; who: string[] };
	onToggle?: (emoji: string) => void;
}) {
	const button = useRef<HTMLButtonElement>(null);
	const badge = useRef<HTMLSpanElement>(null);
	const { emoji, count, mine, who } = group;
	const names = who.join(", ");
	const tip = onToggle
		? who.length === 1 && mine
			? "Remove reaction"
			: mine
				? `${names} · click to remove`
				: `${names} · click to react`
		: names;
	const aria = onToggle
		? mine
			? `Remove ${reactionLabel(emoji)} reaction (${count})`
			: `React with ${reactionLabel(emoji)} (${count}, by ${names})`
		: `${reactionLabel(emoji)} reaction (${count}, by ${names})`;

	if (!onToggle) {
		return (
			<HoverTooltip>
				<TooltipTrigger
					render={
						<Badge
							ref={badge}
							variant="secondary"
							data-slot="reaction"
							className="h-6 rounded-lg px-2 text-xs font-normal"
							aria-label={aria}
						/>
					}
				>
					<span>{emoji}</span>
					{count > 1 ? <span className="tabular-nums">{count}</span> : null}
				</TooltipTrigger>
				<TooltipContent side="bottom" sideOffset={messageTipOffset(badge)}>
					{tip}
				</TooltipContent>
			</HoverTooltip>
		);
	}

	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						ref={button}
						variant="secondary"
						size={count > 1 ? "xs" : "icon-xs"}
						data-slot="reaction"
						aria-pressed={mine}
						aria-label={aria}
						onClick={() => onToggle(emoji)}
					/>
				}
			>
				<span>{emoji}</span>
				{count > 1 ? <span className="tabular-nums">{count}</span> : null}
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={messageTipOffset(button)}>
				{tip}
			</TooltipContent>
		</HoverTooltip>
	);
}

export interface ReactionTriggerProps {
	/** The current participant's active reaction emoji on this message, if any. */
	active?: string;
	/** Called with the chosen emoji (same emoji toggles it off; a different one switches). */
	onReact: (emoji: string) => void;
	/** Alignment of the popover relative to the trigger (`end` for right-aligned owner messages). */
	align?: "start" | "end";
}

/**
 * Quick-react button (last-used emoji, 1-click) paired with a full reaction popover
 * (5 predefined emojis + custom `+` single-emoji input).
 *
 * On desktop pointers (`hover: hover`), hovering the quick-react button opens the popover
 * automatically; clicking the adjacent `SmilePlusIcon` trigger always opens/closes it for
 * keyboard and touch accessibility.
 */
export function ReactionTrigger({ active, onReact, align = "start" }: ReactionTriggerProps) {
	const [open, setOpen] = useState(false);
	const [customOpen, setCustomOpen] = useState(false);
	const [custom, setCustom] = useState("");
	const [invalid, setInvalid] = useState(false);
	const canHover = useCanHover();
	const lastEmoji = useLastReaction();

	const quickRef = useRef<HTMLButtonElement>(null);
	const moreRef = useRef<HTMLButtonElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const hoverOpened = useRef(false);

	const clearTimers = () => {
		if (openTimer.current !== undefined) {
			clearTimeout(openTimer.current);
			openTimer.current = undefined;
		}
		if (closeTimer.current !== undefined) {
			clearTimeout(closeTimer.current);
			closeTimer.current = undefined;
		}
	};

	useEffect(() => () => clearTimers(), []);

	useEffect(() => {
		if (!open) {
			setCustomOpen(false);
			setCustom("");
			setInvalid(false);
			hoverOpened.current = false;
		}
	}, [open]);

	useEffect(() => {
		if (open && customOpen) {
			// Focus the custom emoji input once rendered inside the popover.
			requestAnimationFrame(() => inputRef.current?.focus());
		}
	}, [open, customOpen]);

	const pick = (emoji: string) => {
		clearTimers();
		if (emoji !== active) setLastReaction(emoji);
		setOpen(false);
		onReact(emoji);
	};

	const handleOpenChange = (next: boolean) => {
		clearTimers();
		if (!next) hoverOpened.current = false;
		setOpen(next);
	};

	const onQuickEnter = (e: PointerEvent) => {
		if (!canHover || e.pointerType !== "mouse") return;
		if (closeTimer.current !== undefined) {
			clearTimeout(closeTimer.current);
			closeTimer.current = undefined;
		}
		if (open) return;
		openTimer.current = setTimeout(() => {
			openTimer.current = undefined;
			hoverOpened.current = true;
			setOpen(true);
		}, 200);
	};

	const onHoverAreaEnter = (e: PointerEvent) => {
		if (!canHover || e.pointerType !== "mouse") return;
		if (closeTimer.current !== undefined) {
			clearTimeout(closeTimer.current);
			closeTimer.current = undefined;
		}
	};

	const onHoverAreaLeave = (e: PointerEvent) => {
		if (!canHover || e.pointerType !== "mouse") return;
		if (openTimer.current !== undefined) {
			clearTimeout(openTimer.current);
			openTimer.current = undefined;
		}
		if (!hoverOpened.current || customOpen) return;
		closeTimer.current = setTimeout(() => {
			closeTimer.current = undefined;
			if (hoverOpened.current && !customOpen) {
				hoverOpened.current = false;
				setOpen(false);
			}
		}, 160);
	};

	const submitCustom = (e: FormEvent) => {
		e.preventDefault();
		const trimmed = custom.trim();
		if (!isEmoji(trimmed)) {
			setInvalid(true);
			inputRef.current?.focus();
			return;
		}
		pick(trimmed);
	};

	const trimmedCustom = custom.trim();
	const customValid = isEmoji(trimmedCustom);

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<div
				className="inline-flex items-center"
				onPointerEnter={onHoverAreaEnter}
				onPointerLeave={onHoverAreaLeave}
			>
				<HoverTooltip disabled={open}>
					<TooltipTrigger
						render={
							<Button
								ref={quickRef}
								variant="ghost"
								size="icon-xs"
								data-action="quick-react"
								aria-pressed={active === lastEmoji}
								aria-label={
									active === lastEmoji
										? `Remove ${reactionLabel(lastEmoji)} reaction`
										: `React with ${reactionLabel(lastEmoji)}`
								}
								onPointerEnter={onQuickEnter}
								onClick={() => pick(lastEmoji)}
							/>
						}
					>
						{lastEmoji}
					</TooltipTrigger>
					<TooltipContent side="bottom" sideOffset={messageTipOffset(quickRef)}>
						{active === lastEmoji ? `Remove ${lastEmoji}` : `React ${lastEmoji}`}
					</TooltipContent>
				</HoverTooltip>

				<HoverTooltip disabled={open}>
					<TooltipTrigger
						render={
							<PopoverTrigger
								render={
									<Button
										ref={moreRef}
										variant="ghost"
										size="icon-xs"
										data-action="react"
										aria-label="More reactions"
										onClick={() => {
											clearTimers();
											hoverOpened.current = false;
										}}
									/>
								}
							/>
						}
					>
						<SmilePlusIcon />
					</TooltipTrigger>
					<TooltipContent side="bottom" sideOffset={messageTipOffset(moreRef)}>
						More reactions
					</TooltipContent>
				</HoverTooltip>
			</div>

			<PopoverContent
				side="top"
				align={align}
				className="w-auto p-1.5"
				onPointerEnter={onHoverAreaEnter}
				onPointerLeave={onHoverAreaLeave}
			>
				{customOpen ? (
					<form onSubmit={submitCustom} className="flex items-center gap-1" aria-label="Custom emoji reaction">
						<Input
							ref={inputRef}
							type="text"
							value={custom}
							onChange={(e) => {
								setCustom(e.target.value);
								if (invalid) setInvalid(false);
							}}
							placeholder="Emoji"
							aria-label="Custom emoji"
							aria-invalid={invalid || undefined}
							className="h-7 w-20 px-2 text-center text-sm"
							maxLength={32}
							autoComplete="off"
							spellCheck={false}
						/>
						<Button
							type="submit"
							variant="ghost"
							size="icon-xs"
							disabled={!customValid}
							aria-label="Use custom emoji"
						>
							<CheckIcon />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label="Cancel custom emoji"
							onClick={() => {
								setCustomOpen(false);
								setCustom("");
								setInvalid(false);
							}}
						>
							<XIcon />
						</Button>
					</form>
				) : (
					<div role="group" aria-label="Reactions" className="flex items-center gap-1">
						{PREDEFINED_REACTIONS.map(({ emoji, label }) => (
							<HoverTooltip key={emoji}>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-sm"
											aria-pressed={emoji === active}
											aria-label={label}
											onClick={() => pick(emoji)}
										/>
									}
								>
									{emoji}
								</TooltipTrigger>
								<TooltipContent side="top">{label}</TooltipContent>
							</HoverTooltip>
						))}
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-sm"
										data-action="custom-react"
										aria-label="Custom emoji"
										onClick={() => {
											hoverOpened.current = false;
											setCustomOpen(true);
										}}
									/>
								}
							>
								<PlusIcon />
							</TooltipTrigger>
							<TooltipContent side="top">Custom emoji</TooltipContent>
						</HoverTooltip>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
