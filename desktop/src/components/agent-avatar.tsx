import type { CSSProperties, ReactNode } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { isHex, onColor } from "../theme.ts";
import { AgentBloub } from "./agent-bloub.tsx";
import { AgentFace, type FaceMood, faceOf } from "./agent-face.tsx";

/**
 * An agent's face (`AgentFace`): the shape the owner chose for it, or one that goes by its name. Initials (one or two
 * characters, as the owner wrote them) take the place of a shape nobody chose, on the stock avatar. Without a color of
 * its own it is grey, and the main agent's in the text color. With one, it is drawn in that color, with white or a
 * near-black on it, whichever reads better (`onColor`): the same in every theme, so that an agent is known by its color
 * wherever it is. `xs` (`size-4`) is an icon's own slot inside a compact row or menu item, too small for the eyes. The
 * face's size has a `!`, since a sidebar button sizes every svg inside it (`[&_svg]:size-4`).
 */
type AgentAvatarProps = {
	/** Avatar size (`xs` matches a 16px icon slot; `sm`, `default` and `lg` are stock `Avatar`'s). */
	size?: "xs" | "sm" | "default" | "lg";
	/** Extra layout classes on the root element. */
	className?: string;
	/** Drawn over the avatar: a stock `AvatarBadge`. */
	children?: ReactNode;
	/** What its eyes say, and whether they follow the pointer: in the list of agents. */
	mood?: FaceMood;
	alive?: boolean;
	/** Animates without waiting for the pointer: the preview of the picker. */
	moving?: boolean;
	/** Named for a reader where no text beside it names the agent. */
	"aria-label"?: string;
} & (
	| {
		/** The agent to draw. */
		agent: { id: string; color?: string; /** What it shows in place of its initial. */ initials?: string; /** The shape the owner chose for it (`FACES`, or one of Bloub's). */ shape?: string; /** How it is drawn and its resting face. */ material?: string; expression?: string; /** The main agent: the pine, where no other shape was chosen. */ main?: boolean };
		skeleton?: false;
	}
	/** While the agent is not known yet: a circle at the avatar's size, from stock Skeleton. */
	| { agent?: undefined; skeleton: true }
);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const SIZES = { xs: "size-4", sm: "size-6", default: "size-8", lg: "size-10" } as const;
/** Proportional rounded-block corner radii for every avatar size across the app. */
const RADII = {
	xs: "rounded-[4px] after:rounded-[4px]",
	sm: "rounded-[6px] after:rounded-[6px]",
	default: "rounded-lg after:rounded-lg",
	lg: "rounded-[10px] after:rounded-[10px]",
} as const;
const FALLBACK_RADII = {
	xs: "rounded-[4px]",
	sm: "rounded-[6px]",
	default: "rounded-lg",
	lg: "rounded-[10px]",
} as const;

export function AgentAvatar({ agent, size = "default", className, skeleton, children, mood, alive, moving, "aria-label": label }: AgentAvatarProps) {
	// The same sizes as the avatar itself (size-4, size-6, size-8, size-10), so nothing moves when the agent lands.
	if (skeleton || !agent) return <Skeleton className={cn("shrink-0", FALLBACK_RADII[size], SIZES[size], className)} />;
	const color = isHex(agent.color) ? agent.color.toLowerCase() : undefined;
	const initials = typeof agent.initials === "string" && agent.initials.trim() ? agent.initials.trim() : undefined;
	const face = agent.shape || !initials ? faceOf(agent.id, agent.main, agent.shape) : undefined;
	// Two wide glyphs need less than half the diameter each. Keep the badge outside the clipped fallback.
	const pair = initials && /[^a-z0-9]/i.test(initials) && [...graphemes.segment(initials)].length === 2;
	const style = color ? ({ "--agent": color, "--agent-on": onColor(color) } as CSSProperties) : undefined;
	if (face)
		return (
			<Avatar size={size === "xs" ? "sm" : size} data-agent={agent.id} className={cn("rounded-none after:hidden", size === "xs" && "data-[size=sm]:size-4", className)} role={label ? "img" : undefined} aria-label={label}>
				<AgentBloub id={agent.id} main={agent.main} shape={agent.shape} material={agent.material} expression={agent.expression} color={color} mood={mood} alive={alive} moving={moving} fallback={<AgentFace shape={face} mood={mood} alive={alive} eyes={size !== "xs"} className={cn("size-full!", color ? "text-(--agent)" : agent.main ? "text-foreground" : "text-muted-foreground")} style={{ ...style, "--face-eyes": color ? onColor(color) : "var(--background)" } as CSSProperties} />} />
				{children}
			</Avatar>
		);
	return (
		<Avatar size={size === "xs" ? "sm" : size} data-agent={agent.id} className={cn(RADII[size], size === "xs" && "data-[size=sm]:size-4", pair && "@container", className)} role={label ? "img" : undefined} aria-label={label}>
			<AvatarFallback style={style} className={cn("min-w-0 overflow-hidden whitespace-nowrap", FALLBACK_RADII[size], size === "xs" && "group-data-[size=sm]/avatar:text-[10px]", pair && "text-[min(0.875rem,40cqi)]! leading-none", color && "bg-(--agent) text-(--agent-on)")}>
				{initials}
			</AvatarFallback>
			{children}
		</Avatar>
	);
}
