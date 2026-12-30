import { TerminalIcon } from "lucide-react";
import { useState } from "react";
import { pulseDelay } from "@/lib/pulse";
import { cn } from "@/lib/utils";
import type { TileStatus } from "@/standing";

type AttentionItem = { kind: "waits" | "failed" | "unread"; text: string };

const ATTENTION_TONE: Record<AttentionItem["kind"], string> = {
	waits: "bg-warn text-on-warn",
	failed: "bg-destructive text-destructive-foreground",
	unread: "bg-primary text-primary-foreground",
};

function attentionItems(status: TileStatus): AttentionItem[] {
	const out: AttentionItem[] = [];
	const cap = (n: number) => (n > 9 ? "9+" : String(n));
	if (status.waits > 0) out.push({ kind: "waits", text: status.waits > 1 ? `!${cap(status.waits)}` : "!" });
	if (status.failed > 0) out.push({ kind: "failed", text: status.failed > 1 ? `×${cap(status.failed)}` : "×" });
	if (status.unread > 0) out.push({ kind: "unread", text: cap(status.unread) });
	return out;
}

/**
 * Unified two-corner status badges for every avatar/tile that carries live status (the agents in the side bar and the tabs):
 * - Top-right: cycling attention ticker (`waits` amber `!`, `failed` rose-red `×`, `unread` mint count).
 *   Static when a single attention type is active; smoothly cycles through all active types when mixed (pauses on hover).
 * - Bottom-right: live work dot (`working` stepped pulsing grey, `queued` steady muted), always independent of top-right.
 */
export function TileBadges({
	status,
	size = "sm",
	ringClass = "ring-background",
}: {
	status: TileStatus;
	size?: "xs" | "sm" | "default";
	ringClass?: string;
}) {
	const [animationDelay] = useState(() => pulseDelay());
	const items = attentionItems(status);
	const work: "working" | "queued" | undefined = status.working > 0 ? "working" : status.queued > 0 ? "queued" : undefined;
	// Every other mark comes before a command left running.
	const backgroundOnly = status.background > 0 && !items.length && !work;
	const xs = size === "xs";
	const sm = size === "sm";

	return (
		<>
			{items.length > 0 ? (
				<>
					{items.length > 1 ? (
						<span
							aria-hidden
							className={cn(
								"pointer-events-none absolute z-10 rounded-full bg-faint/55",
								xs ? "-top-[4.5px] -right-[1.5px] size-2.5" : sm ? "-top-[5.5px] -right-[2.5px] size-3" : "-top-[7px] -right-[3px] size-3.5",
							)}
						/>
					) : null}
					<span
						data-slot="tile-attention"
						data-standing={items[0].kind}
						data-waiting={items[0].kind === "waits" ? "" : undefined}
						className={cn(
							"pointer-events-none absolute z-20 overflow-hidden rounded-full ring-2 select-none",
							ringClass,
							xs
								? "-top-[3px] -right-[3px] h-[12px] min-w-[12px]"
								: sm
									? "-top-1 -right-1 h-[14px] min-w-[14px]"
									: "-top-[5px] -right-[5px] h-[16px] min-w-[16px]",
						)}
					>
						<span
							className={cn(
								"flex flex-col",
								items.length === 2 && "animate-badge-tick-2 motion-reduce:animate-none group-hover/tile:[animation-play-state:paused]",
								items.length === 3 && "animate-badge-tick-3 motion-reduce:animate-none group-hover/tile:[animation-play-state:paused]",
							)}
						>
							{(items.length > 1 ? [...items, items[0]] : items).map((item, idx) => (
								<span
									key={`${item.kind}-${idx}`}
									className={cn(
										"flex shrink-0 items-center justify-center font-bold tabular-nums",
										ATTENTION_TONE[item.kind],
										xs
											? "h-[12px] min-w-[12px] px-[2.5px] text-[7.5px] leading-[12px]"
											: sm
												? "h-[14px] min-w-[14px] px-[3px] text-[8.5px] leading-[14px]"
												: "h-[16px] min-w-[16px] px-1 text-[9.5px] leading-[16px]",
									)}
								>
									{item.text}
								</span>
							))}
						</span>
					</span>
				</>
			) : null}
			{work ? (
				<span
					data-slot="tile-work"
					data-standing={work}
					style={work === "working" ? { animationDelay } : undefined}
					className={cn(
						"pointer-events-none absolute z-20 rounded-full ring-2 select-none",
						ringClass,
						xs ? "-right-px -bottom-px size-[7px]" : sm ? "-right-px -bottom-px size-2" : "-right-0.5 -bottom-0.5 size-2.5",
						work === "working"
							? "animate-pulse bg-muted-foreground [animation-timing-function:steps(4,jump-none)]"
							: "bg-faint",
					)}
				/>
			) : null}
			{backgroundOnly ? (
				<span
					data-slot="tile-background"
					data-standing="background"
					aria-hidden
					className={cn(
						"pointer-events-none absolute z-20 flex items-center justify-center rounded-full bg-secondary text-add ring-2 select-none",
						ringClass,
						xs ? "-right-[3px] -bottom-[3px] size-[11px]" : sm ? "-right-[3px] -bottom-[3px] size-[13px]" : "-right-1 -bottom-1 size-[15px]",
					)}
				>
					<TerminalIcon className={cn(xs ? "size-[7px]!" : sm ? "size-2!" : "size-[9px]!", "stroke-[2.6]")} />
				</span>
			) : null}
		</>
	);
}
