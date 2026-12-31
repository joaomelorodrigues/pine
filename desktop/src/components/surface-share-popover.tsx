// Standalone P2P surface share control (Canvas, Design, Board).
// Creates permanent, revocable links scoped strictly to one surface with zero chat access.
import {
	CheckIcon,
	ClipboardListIcon,
	ClockIcon,
	CopyIcon,
	EyeIcon,
	HandIcon,
	InfinityIcon,
	Link2Icon,
	MessageSquarePlusIcon,
	ShieldCheckIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import {
	allowedRolesForTarget,
	defaultRoleForTarget,
	type ShareRole,
	type ShareTarget,
} from "../../../src/live-links.ts";
import { store, useModel } from "../model.ts";
import { anchorOf, canShareText, shareIcon, shareUrl } from "../share.ts";
import { ago, plural, until } from "../text.ts";

interface RoleChoice {
	role: ShareRole;
	title: string;
	shortLabel: string;
	desc: string;
	icon: typeof EyeIcon;
}

function surfaceHeading(target: ShareTarget): string {
	if (target.kind === "canvas") return "Share this Canvas app";
	if (target.kind === "design") return "Share this Design";
	return "Share this Board";
}

function roleChoicesFor(target: ShareTarget): RoleChoice[] {
	if (target.kind === "canvas") {
		return [
			{
				role: "interact",
				title: "Interactive",
				shortLabel: "Interactive",
				desc: "Live shared state & cursors; cannot edit code or chat",
				icon: HandIcon,
			},
			{
				role: "viewer",
				title: "View only",
				shortLabel: "Viewer",
				desc: "Watch live updates and cursors, read-only",
				icon: EyeIcon,
			},
		];
	}
	if (target.kind === "design") {
		return [
			{
				role: "interact",
				title: "Review & pins",
				shortLabel: "Review & pins",
				desc: "Inspect frames and drop review pins",
				icon: MessageSquarePlusIcon,
			},
			{
				role: "viewer",
				title: "View only",
				shortLabel: "Viewer",
				desc: "Inspect frames and live cursors, read-only",
				icon: EyeIcon,
			},
		];
	}
	return [
		{
			role: "collaborator",
			title: "Collaborator",
			shortLabel: "Collaborator",
			desc: "Add tasks, answer blockers, view & upload board files",
			icon: ClipboardListIcon,
		},
		{
			role: "viewer",
			title: "View only",
			shortLabel: "Viewer",
			desc: "Read tasks, progress, notes, and attached files",
			icon: EyeIcon,
		},
	];
}

function shortRoleFor(target: ShareTarget, role: ShareRole): string {
	const found = roleChoicesFor(target).find((c) => c.role === role);
	if (found) return found.shortLabel;
	return role === "collaborator" ? "Collaborator" : role === "interact" ? "Interactive" : "Viewer";
}

function SurfaceShareBody({
	agent,
	session,
	target,
	label,
}: {
	agent: string;
	session: string;
	target: ShareTarget;
	label?: string;
}) {
	const s = useModel(store);
	const { invites, grants } = s.sharesForTarget(agent, session, target);
	const choices = roleChoicesFor(target);
	const allowed = allowedRolesForTarget(target);
	const [selectedRole, setSelectedRole] = useState<ShareRole>(() => defaultRoleForTarget(target));
	const [creating, setCreating] = useState(false);
	const [busyId, setBusyId] = useState<string | undefined>();
	const canNativeShare = canShareText();
	const ShareGlyph = shareIcon();

	const createLink = async () => {
		if (creating) return;
		setCreating(true);
		try {
			await store.createAndCopySurfaceShareLink(agent, session, target, selectedRole, label);
		} finally {
			setCreating(false);
		}
	};

	const createAndNativeShare = async (el: HTMLButtonElement | null) => {
		if (creating) return;
		setCreating(true);
		try {
			const inv = await store.createAndCopySurfaceShareLink(agent, session, target, selectedRole, label);
			if (inv) {
				await shareUrl(inv.link, { title: label || surfaceHeading(target), anchor: anchorOf(el) });
			}
		} finally {
			setCreating(false);
		}
	};

	const updateGrantRole = async (id: string, role: ShareRole) => {
		setBusyId(`role:${id}`);
		try {
			await store.updateShareGrantRole(id, role);
		} finally {
			setBusyId(undefined);
		}
	};

	const revokeGrant = async (id: string) => {
		setBusyId(id);
		try {
			await store.revokeShareGrant(id);
		} finally {
			setBusyId(undefined);
		}
	};

	const revokeInvite = async (id: string) => {
		setBusyId(id);
		try {
			await store.revokeShareInvite(id);
		} finally {
			setBusyId(undefined);
		}
	};

	const roleSelectItems = choices.map((c) => ({ value: c.role, label: c.shortLabel }));

	return (
		<div className="flex flex-col text-sm" data-slot="surface-share-body">
			<div className="flex flex-col gap-1 px-3.5 pt-3 pb-2">
				<div className="flex items-center justify-between gap-2">
					<span className="truncate text-xs font-medium text-foreground">{surfaceHeading(target)}</span>
					<Badge variant="secondary" className="h-5 shrink-0 gap-1 px-1.5 text-[10px]">
						<ShieldCheckIcon className="size-3" />
						No chat access
					</Badge>
				</div>
				<div className="text-xs text-muted-foreground">
					Opens live in Pine or any browser. Permanent until revoked.
				</div>
			</div>

			<div className="flex flex-col gap-1 px-2.5 pb-2.5" role="radiogroup" aria-label="Surface access">
				{choices.map((opt) => {
					const Icon = opt.icon;
					const selected = selectedRole === opt.role;
					return (
						<button
							key={opt.role}
							type="button"
							role="radio"
							aria-checked={selected}
							onClick={() => setSelectedRole(opt.role)}
							className={cn(
								"flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
								selected ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/50",
							)}
						>
							<Icon className={cn("mt-0.5 size-4 shrink-0", selected ? "text-info" : "text-muted-foreground")} />
							<div className="min-w-0 flex-1">
								<div className="text-xs font-medium leading-snug">{opt.title}</div>
								<div className="text-[11px] leading-snug text-muted-foreground">{opt.desc}</div>
							</div>
							{selected ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-info" /> : null}
						</button>
					);
				})}
			</div>

			<div className="flex items-center gap-1.5 px-3.5 pb-3">
				<Button
					size="sm"
					variant="secondary"
					className="flex-1 justify-center"
					disabled={creating}
					onClick={() => void createLink()}
				>
					{creating ? <Spinner data-icon="inline-start" /> : <Link2Icon data-icon="inline-start" />}
					Copy permanent link
				</Button>
				{canNativeShare ? (
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									size="icon-sm"
									variant="outline"
									disabled={creating}
									aria-label="Create and share link"
									onClick={(e) => void createAndNativeShare(e.currentTarget)}
								/>
							}
						>
							<ShareGlyph />
						</TooltipTrigger>
						<TooltipContent>Share…</TooltipContent>
					</HoverTooltip>
				) : null}
			</div>

			{grants.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1.5 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(grants.length, "connected guest")}
						</div>
						<div className="flex max-h-44 flex-col gap-2 overflow-y-auto pt-0.5">
							{grants.map((g) => (
								<div key={g.id} className="flex items-center gap-2">
									<Avatar size="sm" className="rounded-lg after:rounded-lg">
										<AvatarFallback className="rounded-lg bg-secondary text-[11px] font-semibold text-secondary-foreground">
											{g.device.slice(0, 1).toUpperCase()}
										</AvatarFallback>
										<AvatarBadge
											className={cn("ring-popover", g.online ? "bg-add" : "bg-muted-foreground/50")}
											aria-label={g.online ? "Online" : "Offline"}
										/>
									</Avatar>
									<div className="min-w-0 flex-1">
										<div className="truncate text-xs leading-4 font-medium text-foreground">{g.device}</div>
										<div className="truncate text-[11px] leading-4 text-muted-foreground">
											{g.online ? "Live now" : `Last seen ${ago(g.lastSeenAt)}`}
										</div>
									</div>
									<Select
										items={roleSelectItems}
										value={g.role}
										disabled={busyId === `role:${g.id}` || busyId === g.id}
										onValueChange={(v) => {
											if (v && allowed.includes(v as ShareRole)) {
												void updateGrantRole(g.id, v as ShareRole);
											}
										}}
									>
										<SelectTrigger size="sm" aria-label={`Role for ${g.device}`} className="h-7 shrink-0 text-xs">
											<SelectValue>{shortRoleFor(target, g.role)}</SelectValue>
										</SelectTrigger>
										<SelectContent align="end" alignItemWithTrigger={false}>
											<SelectGroup>
												{roleSelectItems.map((o) => (
													<SelectItem key={o.value} value={o.value}>
														{o.label}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
									<HoverTooltip>
										<TooltipTrigger
											render={
												<Button
													variant="ghost"
													size="icon-xs"
													disabled={busyId === g.id || busyId === `role:${g.id}`}
													aria-label={`Revoke ${g.device}`}
													className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
													onClick={() => void revokeGrant(g.id)}
												/>
											}
										>
											{busyId === g.id ? <Spinner /> : <XIcon />}
										</TooltipTrigger>
										<TooltipContent>Revoke</TooltipContent>
									</HoverTooltip>
								</div>
							))}
						</div>
					</div>
				</>
			) : null}

			{invites.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(invites.length, "active link")}
						</div>
						<div className="flex max-h-36 flex-col gap-2 overflow-y-auto pt-1">
							{invites.map((inv) => {
								const cachedLink = store.lastCreatedInviteLinks.get(inv.id);
								const isPermanent = inv.expiresAt === 0;
								return (
									<div key={inv.id} className="flex items-center gap-2 rounded-md py-0.5">
										<span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground" aria-hidden="true">
											{isPermanent ? <InfinityIcon className="size-3.5" /> : <ClockIcon className="size-3.5" />}
										</span>
										<div className="min-w-0 flex-1">
											<div className="truncate text-xs leading-4 font-medium text-foreground">
												{shortRoleFor(target, inv.role)} link
											</div>
											<div className="truncate text-[11px] leading-4 text-muted-foreground">
												{inv.uses ? `${plural(inv.uses, "join")} · ` : ""}
												{isPermanent ? "Permanent" : `Expires ${until(inv.expiresAt)}`}
											</div>
										</div>
										{cachedLink ? (
											<HoverTooltip>
												<TooltipTrigger
													render={
														<Button
															variant="ghost"
															size="icon-xs"
															aria-label="Copy link"
															onClick={() => void store.copyText(cachedLink, "Link copied.")}
														/>
													}
												>
													<CopyIcon />
												</TooltipTrigger>
												<TooltipContent>Copy link</TooltipContent>
											</HoverTooltip>
										) : null}
										<HoverTooltip>
											<TooltipTrigger
												render={
													<Button
														variant="ghost"
														size="icon-xs"
														disabled={busyId === inv.id}
														aria-label="Revoke share link"
														className="text-muted-foreground hover:text-destructive"
														onClick={() => void revokeInvite(inv.id)}
													/>
												}
											>
												{busyId === inv.id ? <Spinner /> : <XIcon />}
											</TooltipTrigger>
											<TooltipContent>Revoke</TooltipContent>
										</HoverTooltip>
									</div>
								);
							})}
						</div>
					</div>
				</>
			) : null}
		</div>
	);
}

/** Toolbar Share button + popover/sheet for standalone Canvas, Design, or Board sharing. */
export function SurfaceShareControl({
	agent,
	session,
	target,
	label,
	compact = false,
}: {
	agent: string;
	session: string;
	target: ShareTarget;
	label?: string;
	/** Render icon-only when toolbar space is tight (shows live count badge when active). */
	compact?: boolean;
}) {
	const s = useModel(store);
	const isMobile = useIsMobile();
	const [open, setOpen] = useState(false);
	const ShareGlyph = shareIcon();
	const { invites, grants, onlineCount } = s.sharesForTarget(agent, session, target);
	const activeCount = grants.length + invites.length;

	const triggerButton = (
		<Button
			variant={onlineCount > 0 || activeCount > 0 ? "secondary" : "ghost"}
			size={compact && onlineCount === 0 && activeCount === 0 ? "icon-xs" : "xs"}
			data-action="surface-share"
			data-share-kind={target.kind}
			aria-label={surfaceHeading(target)}
			className="gap-1"
		>
			{onlineCount > 0 ? <span className="size-1.5 rounded-full bg-add" aria-hidden="true" /> : null}
			<ShareGlyph className="size-3.5" />
			{!compact ? <span>Share</span> : null}
			{onlineCount > 0 ? (
				<span className="font-mono text-[10px] tabular-nums">{onlineCount}</span>
			) : activeCount > 0 ? (
				<span className="font-mono text-[10px] text-muted-foreground tabular-nums">{activeCount}</span>
			) : null}
		</Button>
	);

	if (isMobile) {
		return (
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger render={triggerButton} />
				<SheetContent side="bottom" className="gap-0 p-0 pb-[max(0.75rem,var(--safe-bottom))]">
					<SheetHeader className="sr-only">
						<SheetTitle>{surfaceHeading(target)}</SheetTitle>
						<SheetDescription>Create and manage standalone P2P links for this surface.</SheetDescription>
					</SheetHeader>
					<SurfaceShareBody agent={agent} session={session} target={target} label={label} />
				</SheetContent>
			</Sheet>
		);
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<HoverTooltip>
				<TooltipTrigger render={<PopoverTrigger render={triggerButton} />} />
				<TooltipContent>{surfaceHeading(target)}</TooltipContent>
			</HoverTooltip>
			<PopoverContent align="end" className="w-80 gap-0 p-0">
				<SurfaceShareBody agent={agent} session={session} target={target} label={label} />
			</PopoverContent>
		</Popover>
	);
}
