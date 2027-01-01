import type { ReactNode } from "react";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agent-avatar";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Separator } from "@/components/ui/separator";
import { a2aCardIsExportable } from "../../../src/a2a-sanitize.ts";
import type { A2AAgentCard } from "../api.ts";

export type ParticipantAvatarSpec = {
	id: string;
	/** Present for agents with custom colors/initials/main mark; omitted for plain squircle human avatars. */
	color?: string;
	initials?: string;
	main?: boolean;
	/** When true, renders the neutral secondary squircle initial matching Pine's human avatars. */
	neutral?: boolean;
};

export type ParticipantAction = {
	label: string;
	icon?: ReactNode;
	variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
	disabled?: boolean;
	onClick: () => void;
};

/**
 * Single unified participant model for both humans and agents in shared rooms,
 * participant panels, and P2P directories — zero visual split between human and agent cards.
 */
export type ParticipantProfile = {
	id: string;
	name: string;
	/** Optional @handle (without leading @) for mentions. */
	handle?: string;
	avatar: ParticipantAvatarSpec;
	/** Live presence state. */
	online?: boolean;
	/** True when currently generating or executing a task. */
	working?: boolean;
	/** Compact single-line subtitle (e.g. "Host", "You · Guest", "Paul's agent · sandboxed"). */
	roleLabel?: string;
	/** Optional machine/peer origin (e.g. "mm.tailnet"). */
	hostLabel?: string;
	/** Optional short bio or agent description (clamped to 2 lines). */
	description?: string;
	/** Optional version string (e.g. "1.0.1"). */
	version?: string;
	/** Optional capability/skill names (e.g. from A2A AgentCard skills). */
	skills?: Array<{ id: string; name: string; description?: string }>;
	/** Optional short metadata chips (e.g. "Exportable", "Read-only", "Sandboxed"). */
	meta?: string[];
	/** Contextual CTAs shown at the bottom of the hovercard (e.g. @Mention, Clone, Edit name). */
	actions?: ParticipantAction[];
};

const HUMAN_SIZES = {
	xs: "size-4 rounded-[4px] after:rounded-[4px]",
	sm: "size-6 rounded-[6px] after:rounded-[6px]",
	default: "size-8 rounded-lg after:rounded-lg",
	lg: "size-10 rounded-[10px] after:rounded-[10px]",
} as const;

const HUMAN_FALLBACK_SIZES = {
	xs: "rounded-[4px] text-[9px]",
	sm: "rounded-[6px] text-xs",
	default: "rounded-lg text-xs",
	lg: "rounded-[10px] text-sm",
} as const;

/** Unified squircle avatar for both humans and agents, with optional presence badge. */
export function ParticipantAvatar({
	avatar,
	name,
	size = "default",
	online,
	working,
	showStatus = false,
	className,
	"aria-label": ariaLabel,
}: {
	avatar: ParticipantAvatarSpec;
	name: string;
	size?: "xs" | "sm" | "default" | "lg";
	online?: boolean;
	working?: boolean;
	showStatus?: boolean;
	className?: string;
	"aria-label"?: string;
}) {
	const badge = showStatus ? (
		<AvatarBadge
			className={cn(
				"ring-background",
				working ? "bg-info" : online === false ? "bg-muted-foreground/45" : "bg-add",
			)}
			aria-label={working ? "Working" : online === false ? "Offline" : "Online"}
		/>
	) : null;

	if (avatar.neutral) {
		const initial = (avatar.initials || name || "?").trim().slice(0, 2).toUpperCase();
		return (
			<Avatar
				size={size === "xs" ? "sm" : size}
				className={cn("shrink-0", HUMAN_SIZES[size], size === "xs" && "data-[size=sm]:size-4", className)}
				role={ariaLabel ? "img" : undefined}
				aria-label={ariaLabel}
			>
				<AvatarFallback
					className={cn(
						"min-w-0 overflow-hidden bg-secondary font-semibold text-secondary-foreground",
						HUMAN_FALLBACK_SIZES[size],
					)}
				>
					{initial.slice(0, 1)}
				</AvatarFallback>
				{badge}
			</Avatar>
		);
	}

	return (
		<AgentAvatar
			agent={{ id: avatar.id, color: avatar.color, initials: avatar.initials, main: avatar.main }}
			size={size}
			className={className}
			aria-label={ariaLabel}
		>
			{badge}
		</AgentAvatar>
	);
}

/** Extract compact, sanitized profile enrichments from an optional A2A v1.0 AgentCard. */
export function a2aCardToProfileFields(
	card?: A2AAgentCard,
): Pick<ParticipantProfile, "description" | "version" | "skills" | "meta"> {
	if (!card) return {};
	const meta: string[] = [];
	if (a2aCardIsExportable(card)) meta.push("Exportable");
	const skills = (card.skills ?? [])
		.filter((s) => Boolean(s?.name?.trim()))
		.map((s) => ({
			id: s.id || s.name,
			name: s.name.trim(),
			description: s.description?.trim() || undefined,
		}));
	return {
		description: card.description?.trim() || undefined,
		version: card.version?.trim() || undefined,
		skills: skills.length > 0 ? skills : undefined,
		meta: meta.length > 0 ? meta : undefined,
	};
}

/**
 * Discord / GitHub style hovercard bound to any participant avatar (human or agent).
 * Works identically inside Participants panels and on shared-conversation message avatars.
 */
export function ParticipantHovercard({
	profile,
	children,
	side = "right",
	align = "start",
	className,
	triggerClassName,
	defaultOpen,
	open,
	onOpenChange,
}: {
	profile: ParticipantProfile;
	children: ReactNode;
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	className?: string;
	triggerClassName?: string;
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const skills = profile.skills ?? [];
	const visibleSkills = skills.slice(0, 4);
	const extraSkills = Math.max(0, skills.length - visibleSkills.length);
	const meta = profile.meta ?? [];
	const actions = profile.actions ?? [];

	return (
		<HoverCard defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange}>
			<HoverCardTrigger
				delay={150}
				closeDelay={120}
				render={
					<button
						type="button"
						data-slot="participant-hovercard-trigger"
						data-participant={profile.id}
						aria-label={`View profile of ${profile.name}`}
						className={cn(
							"inline-flex shrink-0 cursor-pointer items-center rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
							triggerClassName,
						)}
					/>
				}
			>
				{children}
			</HoverCardTrigger>
			<HoverCardContent
				side={side}
				align={align}
				sideOffset={8}
				data-slot="participant-hovercard"
				className={cn("flex w-72 flex-col gap-2.5 p-3", className)}
			>
				<div className="flex items-start gap-2.5">
					<ParticipantAvatar
						avatar={profile.avatar}
						name={profile.name}
						size="default"
						online={profile.online}
						working={profile.working}
						showStatus={profile.online !== undefined || profile.working === true}
					/>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
							<span className="truncate text-sm leading-tight font-medium text-popover-foreground">
								{profile.name}
							</span>
							{profile.handle && profile.handle !== profile.name ? (
								<span className="truncate font-mono text-[11px] text-muted-foreground">
									@{profile.handle}
								</span>
							) : null}
							{profile.version ? (
								<span className="font-mono text-[10px] text-muted-foreground">
									v{profile.version}
								</span>
							) : null}
						</div>
						{profile.roleLabel || profile.hostLabel ? (
							<div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
								<span className="truncate">
									{[profile.roleLabel, profile.hostLabel].filter(Boolean).join(" · ")}
								</span>
							</div>
						) : null}
					</div>
				</div>

				{profile.description ? (
					<p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
						{profile.description}
					</p>
				) : null}

				{visibleSkills.length > 0 || meta.length > 0 ? (
					<div className="flex flex-wrap items-center gap-1">
						{visibleSkills.map((skill) => (
							<Badge
								key={skill.id}
								variant="secondary"
								className="h-5 max-w-44 truncate px-1.5 text-[11px] font-normal"
								title={skill.description || skill.name}
							>
								{skill.name}
							</Badge>
						))}
						{extraSkills > 0 ? (
							<Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px] text-muted-foreground">
								+{extraSkills}
							</Badge>
						) : null}
						{meta.map((tag) => (
							<Badge
								key={tag}
								variant="outline"
								className="h-5 px-1.5 text-[10px] font-normal text-muted-foreground"
							>
								{tag}
							</Badge>
						))}
					</div>
				) : null}

				{actions.length > 0 ? (
					<>
						<Separator />
						<div className="flex flex-wrap items-center gap-1.5">
							{actions.map((act) => (
								<Button
									key={act.label}
									type="button"
									size="xs"
									variant={act.variant ?? "outline"}
									disabled={act.disabled}
									onClick={act.onClick}
								>
									{act.icon}
									<span>{act.label}</span>
								</Button>
							))}
						</div>
					</>
				) : null}
			</HoverCardContent>
		</HoverCard>
	);
}

/**
 * Discord-style unified Participants list: shows everyone in a room indifferently
 * (humans and agents together) with a ParticipantHovercard on every avatar.
 */
export function ParticipantsList({
	participants,
	hoverSide = "left",
	className,
	rowAction,
}: {
	participants: ParticipantProfile[];
	hoverSide?: "top" | "right" | "bottom" | "left";
	className?: string;
	rowAction?: (profile: ParticipantProfile) => ReactNode;
}) {
	const onlineList = participants.filter((p) => p.online !== false);
	const offlineList = participants.filter((p) => p.online === false);

	const renderRow = (p: ParticipantProfile) => (
		<div
			key={p.id}
			data-slot="participant-row"
			data-participant={p.id}
			className={cn(
				"flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60",
				p.online === false && "opacity-60",
			)}
		>
			<ParticipantHovercard profile={p} side={hoverSide} align="start">
				<ParticipantAvatar
					avatar={p.avatar}
					name={p.name}
					size="sm"
					online={p.online}
					working={p.working}
					showStatus
				/>
			</ParticipantHovercard>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5">
					<span className="truncate text-xs leading-4 font-medium text-foreground">{p.name}</span>
					{p.working ? (
						<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-info" aria-label="Working" />
					) : null}
				</div>
				{p.roleLabel ? (
					<div className="truncate text-[11px] leading-4 text-muted-foreground">{p.roleLabel}</div>
				) : null}
			</div>
			{rowAction ? rowAction(p) : null}
		</div>
	);

	return (
		<div className={cn("flex flex-col gap-3", className)}>
			{onlineList.length > 0 ? (
				<div className="flex flex-col gap-0.5">
					<div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
						Online — {onlineList.length}
					</div>
					{onlineList.map(renderRow)}
				</div>
			) : null}
			{offlineList.length > 0 ? (
				<div className="flex flex-col gap-0.5">
					<div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
						Offline — {offlineList.length}
					</div>
					{offlineList.map(renderRow)}
				</div>
			) : null}
		</div>
	);
}
