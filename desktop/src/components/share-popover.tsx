// Single-room live-reference sharing controls, split into two distinct jobs with zero duplication:
// - `ComposerShareButton` (next to `+` in the composer): create a link to this chat ("View only" or "Can chat").
// - `ConversationShareControl` (header chip): view and manage who is participating in this chat.
import { CheckIcon, ClockIcon, CopyIcon, EyeIcon, Link2Icon, Link2OffIcon, MessageSquareIcon, RadioIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ConversationShareSummary, ShareRole } from "../api.ts";
import { store, type Tab, useModel } from "../model.ts";
import { anchorOf, canShareText, shareIcon, shareUrl } from "../share.ts";
import { ago, plural, until } from "../text.ts";
import { agentName } from "../agent-names.ts";

function roleLabel(role: ShareRole): string {
	return role === "chat" ? "Can chat" : "View only";
}

function inviteLabel(role: ShareRole): string {
	return role === "chat" ? "Chat link" : "View-only link";
}

/** Composer Share popover body: create a single-use P2P link to this chat ("View only" or "Can chat"). */
function ShareCreateBody({
	agent,
	session,
	tab,
	share,
}: {
	agent: string;
	session: string;
	tab?: Tab;
	share?: ConversationShareSummary;
}) {
	const [chatMode, setChatMode] = useState<ShareRole>(() =>
		share?.grants.some((g) => g.role === "viewer") && !share?.grants.some((g) => g.role === "chat") ? "viewer" : "chat",
	);
	const [creating, setCreating] = useState(false);
	const canNativeShare = canShareText();
	const ShareGlyph = shareIcon();

	const createLink = async () => {
		if (creating) return;
		setCreating(true);
		try {
			await store.createAndCopyShareLink(agent, session, chatMode, tab);
		} finally {
			setCreating(false);
		}
	};

	const createAndNativeShare = async (el: HTMLButtonElement | null) => {
		if (creating) return;
		setCreating(true);
		try {
			const inv = await store.createAndCopyShareLink(agent, session, chatMode, tab);
			if (inv) {
				await shareUrl(inv.link, { title: store.titleOf(agent, session), anchor: anchorOf(el) });
			}
		} finally {
			setCreating(false);
		}
	};

	const chatOptions: Array<{ mode: ShareRole; title: string; desc: string; icon: typeof EyeIcon }> = [
		{
			mode: "viewer",
			title: "View only",
			desc: "Follow along live, read-only",
			icon: EyeIcon,
		},
		{
			mode: "chat",
			title: "Can chat",
			desc: "Chat here and bring agents into the room (sandboxed)",
			icon: MessageSquareIcon,
		},
	];

	return (
		<div className="flex flex-col text-sm">
			<div className="flex flex-col gap-0.5 px-3.5 pt-3 pb-2">
				<div className="text-xs font-medium text-foreground">Share this chat</div>
				<div className="text-xs text-muted-foreground">
					Opens live in Pine or any browser. P2P encrypted.
				</div>
			</div>

			<div className="flex flex-col gap-1 px-2.5 pb-2.5" role="radiogroup" aria-label="Chat access">
				{chatOptions.map((opt) => {
					const Icon = opt.icon;
					const selected = chatMode === opt.mode;
					return (
						<button
							key={opt.mode}
							type="button"
							role="radio"
							aria-checked={selected}
							onClick={() => setChatMode(opt.mode)}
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
					Copy chat link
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
		</div>
	);
}

/** Header Participants popover body: who is in this chat (agents + guests), unused links, and stop-sharing. */
function ParticipantsBody({
	agent,
	session,
	share,
	onClose,
}: {
	agent: string;
	session: string;
	share?: ConversationShareSummary;
	onClose: () => void;
}) {
	const s = useModel(store);
	const [busyId, setBusyId] = useState<string | undefined>();
	const [stopping, setStopping] = useState(false);

	const grants = share?.grants ?? [];
	const invites = share?.invites ?? [];
	const hostAgentInfo = s.agent(agent) ?? { id: agent };
	const roomAgents = share?.roomAgents ?? [];
	const extraHostAgents = roomAgents.filter((a) => a.owner === "host" && a.id !== agent);
	const guestAgents = roomAgents.filter((a) => a.owner === "guest");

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

	const removeAgent = async (targetAgent: string, grantId?: string) => {
		const key = `agent:${grantId ?? "host"}:${targetAgent}`;
		setBusyId(key);
		try {
			await store.removeRoomAgent(agent, session, targetAgent, grantId);
		} finally {
			setBusyId(undefined);
		}
	};

	const stopChat = async () => {
		if (!share) return;
		setStopping(true);
		try {
			await store.stopSharing(agent, session);
			onClose();
		} finally {
			setStopping(false);
		}
	};

	return (
		<div className="flex flex-col text-sm">
			<div className="flex flex-col gap-1 px-3.5 py-3">
				<div className="text-xs font-medium text-muted-foreground">
					In this chat
				</div>
				<div className="flex max-h-64 flex-col gap-2.5 overflow-y-auto pt-1 pb-0.5">
					{/* Host primary agent */}
					<div className="flex items-center gap-2.5">
						<AgentAvatar agent={hostAgentInfo} size="default">
							<AvatarBadge className="bg-add ring-popover" aria-label="Online" />
						</AgentAvatar>
						<div className="min-w-0 flex-1">
							<div className="truncate text-xs leading-4 font-medium text-foreground">{agentName(agent)}</div>
							<div className="truncate text-[11px] leading-4 text-muted-foreground">Host agent</div>
						</div>
					</div>

					{/* Other local host agents brought into this chat via @mention */}
					{extraHostAgents.map((a) => {
						const info = s.agent(a.id) ?? { id: a.id, color: a.color, initials: a.initials };
						const rowKey = `agent:host:${a.id}`;
						return (
							<div key={`host:${a.id}`} className="flex items-center gap-2.5">
								<AgentAvatar agent={info} size="default">
									<AvatarBadge className="bg-add ring-popover" aria-label="Online" />
								</AgentAvatar>
								<div className="min-w-0 flex-1">
									<div className="truncate text-xs leading-4 font-medium text-foreground">@{a.handle}</div>
									<div className="truncate text-[11px] leading-4 text-muted-foreground">Your agent · in room</div>
								</div>
								<Button
									variant="ghost"
									size="xs"
									disabled={busyId === rowKey}
									className="w-16 shrink-0 justify-start text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
									onClick={() => void removeAgent(a.id)}
								>
									{busyId === rowKey ? <Spinner /> : "Remove"}
								</Button>
							</div>
						);
					})}

					{/* Guest-brought remote agents */}
					{guestAgents.map((a) => {
						const rowKey = `agent:${a.grantId ?? ""}:${a.id}`;
						return (
							<div key={`guest:${a.grantId}:${a.id}`} className="flex items-center gap-2.5">
								<AgentAvatar
									agent={{ id: a.id, color: a.color, initials: a.initials }}
									size="default"
								>
									<AvatarBadge
										className={cn("ring-popover", a.online ? "bg-add" : "bg-destructive")}
										aria-label={a.online ? "Online" : "Offline"}
									/>
								</AgentAvatar>
								<div className="min-w-0 flex-1">
									<div className="truncate text-xs leading-4 font-medium text-foreground">@{a.handle}</div>
									<div className="truncate text-[11px] leading-4 text-muted-foreground">
										{a.ownerName}&apos;s agent · {a.online ? "sandboxed" : "offline"}
									</div>
								</div>
								<Button
									variant="ghost"
									size="xs"
									disabled={busyId === rowKey}
									className="w-16 shrink-0 justify-start text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
									onClick={() => void removeAgent(a.id, a.grantId)}
								>
									{busyId === rowKey ? <Spinner /> : "Remove"}
								</Button>
							</div>
						);
					})}

					{/* Connected human guests */}
					{grants.map((g) => (
						<div key={g.id} className="flex items-center gap-2.5">
							<Avatar size="default" className="rounded-lg after:rounded-lg">
								<AvatarFallback className="rounded-lg bg-secondary text-xs font-semibold text-secondary-foreground">
									{g.device.slice(0, 1).toUpperCase()}
								</AvatarFallback>
								<AvatarBadge
									className={cn("ring-popover", g.online ? "bg-add" : "bg-destructive")}
									aria-label={g.online ? "Online" : "Offline"}
								/>
							</Avatar>
							<div className="min-w-0 flex-1">
								<div className="truncate text-xs leading-4 font-medium text-foreground">{g.device}</div>
								<div className="truncate text-[11px] leading-4 text-muted-foreground">
									{roleLabel(g.role)} · {g.online ? "Live now" : `Last seen ${ago(g.lastSeenAt)}`}
								</div>
							</div>
							<Button
								variant="ghost"
								size="xs"
								disabled={busyId === g.id}
								className="w-16 shrink-0 justify-start text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
								onClick={() => void revokeGrant(g.id)}
							>
								{busyId === g.id ? <Spinner /> : "Revoke"}
							</Button>
						</div>
					))}

					{grants.length === 0 ? (
						<div className="text-xs text-muted-foreground">
							No guests have joined yet.
						</div>
					) : null}
				</div>
			</div>

			{invites.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(invites.length, "unused invite link")}
						</div>
						<div className="flex max-h-36 flex-col gap-2 overflow-y-auto pt-1">
							{invites.map((inv) => {
								const cachedLink = store.lastCreatedInviteLinks.get(inv.id);
								return (
									<div key={inv.id} className="flex items-center gap-2.5 rounded-md py-0.5">
										<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/60 text-muted-foreground" aria-hidden="true">
											<ClockIcon className="size-4" />
										</span>
										<div className="min-w-0 flex-1">
											<div className="truncate text-xs leading-4 font-medium text-foreground">
												{inviteLabel(inv.role)}
											</div>
											<div className="truncate text-[11px] leading-4 text-muted-foreground">
												Not opened yet · expires {until(inv.expiresAt)}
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
														aria-label="Cancel unused invite link"
														className="text-muted-foreground hover:text-destructive"
														onClick={() => void revokeInvite(inv.id)}
													/>
												}
											>
												{busyId === inv.id ? <Spinner /> : <XIcon />}
											</TooltipTrigger>
											<TooltipContent>Cancel</TooltipContent>
										</HoverTooltip>
									</div>
								);
							})}
						</div>
					</div>
				</>
			) : null}

			{share ? (
				<>
					<Separator />
					<div className="p-2">
						<Button
							variant="ghost"
							size="sm"
							disabled={stopping}
							className="w-full justify-start gap-2 border-0 px-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
							onClick={() => void stopChat()}
						>
							<span className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
								{stopping ? <Spinner className="size-3.5" /> : grants.length ? <Link2OffIcon className="size-3.5" /> : <Trash2Icon className="size-3.5" />}
							</span>
							Stop sharing chat
						</Button>
					</div>
				</>
			) : null}
		</div>
	);
}

/** Composer Share button right beside `+`: opens the single-room chat link creator. */
export function ComposerShareButton({ tab }: { tab: Tab }) {
	const s = useModel(store);
	const isMobile = useIsMobile();
	const [open, setOpen] = useState(false);
	const share = tab.isDraft ? undefined : s.shareOf(tab.agent, tab.session);
	const hasLive = !tab.isDraft && s.sessionLiveCount(tab.agent, tab.session) > 0;

	const trigger = (
		<InputGroupButton
			size="icon-sm"
			variant="ghost"
			data-action="share-live"
			aria-label="Share this chat"
			className="relative rounded-full @max-sm/bar:size-7"
		>
			<RadioIcon />
			{hasLive ? (
				<span
					className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-add ring-2 ring-background"
					aria-hidden="true"
				/>
			) : null}
		</InputGroupButton>
	);

	if (isMobile) {
		return (
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger render={trigger} />
				<SheetContent side="bottom" showCloseButton={false} className="gap-0 p-0">
					<SheetHeader className="sr-only">
						<SheetTitle>Share this chat</SheetTitle>
						<SheetDescription>Share this chat live over P2P</SheetDescription>
					</SheetHeader>
					<ShareCreateBody
						agent={tab.agent}
						session={tab.session}
						tab={tab}
						share={share}
					/>
				</SheetContent>
			</Sheet>
		);
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<HoverTooltip>
				<TooltipTrigger render={<PopoverTrigger render={trigger} />} />
				<TooltipContent side="bottom">Share this chat</TooltipContent>
			</HoverTooltip>
			<PopoverContent side="top" align="start" className="w-80 p-0">
				<ShareCreateBody
					agent={tab.agent}
					session={tab.session}
					tab={tab}
					share={share}
				/>
			</PopoverContent>
		</Popover>
	);
}

/** Header participants chip: lists who is in this chat and lets you revoke guests or stop sharing. */
export function ConversationShareControl({ agent, session }: { agent: string; session: string }) {
	const s = useModel(store);
	const isMobile = useIsMobile();
	const [open, setOpen] = useState(false);
	const share = s.shareOf(agent, session);

	const hasShare = Boolean(share && (share.grants.length > 0 || share.invites.length > 0));
	if (!hasShare) return null;

	const grants = share?.grants ?? [];
	const guestAgents = s.roomGuestAgents(agent, session);
	const hasOnline = s.sessionLiveCount(agent, session) > 0;
	const names: string[] = [agent];
	for (const r of guestAgents) names.push(`@${r.handle}`);
	for (const g of grants) names.push(g.device);
	const label =
		names.length > 1
			? names.length <= 3
				? names.join(" · ")
				: `${names.slice(0, 2).join(" · ")} +${names.length - 2}`
			: "Link pending";
	const totalCount = grants.length + guestAgents.length || share?.invites.length || 0;
	const hostAgentInfo = s.agent(agent) ?? { id: agent };

	const trigger = (
		<Button
			variant="ghost"
			size="xs"
			data-slot="share-pill"
			aria-label={`In this chat: ${label}`}
			className="h-6 shrink-0 gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2 text-xs text-muted-foreground hover:text-foreground"
		>
			<span className="flex items-center gap-0.5">
				<AgentAvatar agent={hostAgentInfo} size="xs" />
				{guestAgents.slice(0, 2).map((r) => (
					<AgentAvatar
						key={`${r.grantId}:${r.id}`}
						agent={{ id: r.id, color: r.color, initials: r.initials }}
						size="xs"
					/>
				))}
				{grants.slice(0, Math.max(0, 2 - guestAgents.length)).map((g) => (
					<span
						key={g.id}
						className="inline-flex size-4 items-center justify-center rounded-[4px] bg-secondary text-[9px] font-semibold text-secondary-foreground"
						aria-hidden="true"
					>
						{g.device.slice(0, 1).toUpperCase()}
					</span>
				))}
			</span>
			{hasOnline ? (
				<span className="size-1.5 rounded-full bg-add" aria-hidden="true" />
			) : (
				<Link2Icon className="size-3!" aria-hidden="true" />
			)}
			<span className="hidden max-w-44 truncate @xs:inline">{label}</span>
			<span className="tabular-nums @xs:hidden">{totalCount}</span>
		</Button>
	);

	if (isMobile) {
		return (
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger render={trigger} />
				<SheetContent side="bottom" showCloseButton={false} className="gap-0 p-0">
					<SheetHeader className="sr-only">
						<SheetTitle>In this chat</SheetTitle>
						<SheetDescription>Participants and invite links for this chat</SheetDescription>
					</SheetHeader>
					<ParticipantsBody
						agent={agent}
						session={session}
						share={share}
						onClose={() => setOpen(false)}
					/>
				</SheetContent>
			</Sheet>
		);
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger render={trigger} />
			<PopoverContent align="end" className="w-80 p-0">
				<ParticipantsBody
					agent={agent}
					session={session}
					share={share}
					onClose={() => setOpen(false)}
				/>
			</PopoverContent>
		</Popover>
	);
}
