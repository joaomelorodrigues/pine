// Single-room live-reference sharing controls, split into two distinct jobs with zero duplication:
// - `ComposerShareButton` (next to `+` in the composer): create a link to this chat ("View only", "Can chat", or "Collaborator").
// - `ConversationShareControl` (header chip): view and manage who is participating in this chat.
import { CheckIcon, ClipboardListIcon, ClockIcon, CopyIcon, EyeIcon, Link2Icon, Link2OffIcon, MessageSquareIcon, RadioIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { ParticipantAvatar, ParticipantHovercard, type ParticipantProfile } from "@/components/participant-hovercard";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import { shareRoleCanChat } from "../../../src/live-links.ts";
import type { ConversationShareSummary, ShareRole } from "../api.ts";
import { store, type Tab, useModel } from "../model.ts";
import { anchorOf, canShareText, shareIcon, shareUrl } from "../share.ts";
import { ago, plural, until } from "../text.ts";

function roleLabel(role: ShareRole): string {
	return role === "collaborator" ? "Collaborator" : role === "chat" ? "Can chat" : "View only";
}

function shortRoleLabel(role: ShareRole): string {
	return role === "collaborator" ? "Collaborator" : role === "chat" ? "Chat" : "Viewer";
}

function inviteLabel(role: ShareRole): string {
	return role === "collaborator" ? "Collaborator link" : role === "chat" ? "Chat link" : "View-only link";
}

/** Composer Share popover body: create a reusable P2P link to this chat ("View only", "Can chat", or "Collaborator"). */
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
		share?.grants.some((g) => g.role === "collaborator")
			? "collaborator"
			: share?.grants.some((g) => g.role === "viewer") && !share?.grants.some((g) => shareRoleCanChat(g.role))
				? "viewer"
				: "chat",
	);
	const [creating, setCreating] = useState(false);
	const canNativeShare = canShareText();
	const ShareGlyph = shareIcon();
	const exposedBoards = share?.exposedBoards ?? [];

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
		{
			mode: "collaborator",
			title: "Collaborator",
			desc: "Chat, shared boards & artifacts",
			icon: ClipboardListIcon,
		},
	];

	const ctaLabel =
		chatMode === "collaborator"
			? "Copy collaborator link"
			: chatMode === "chat"
				? "Copy chat link"
				: "Copy view link";

	return (
		<div className="flex flex-col text-sm">
			<div className="flex flex-col gap-0.5 px-3.5 pt-3 pb-2">
				<div className="text-xs font-medium text-foreground">Share this chat</div>
				<div className="text-xs text-muted-foreground">
					Opens live in Pine or any browser. End-to-end encrypted.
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

			{chatMode === "collaborator" && exposedBoards.length > 0 ? (
				<div className="px-3.5 pb-2 text-[11px] text-muted-foreground">
					Exposed boards: {exposedBoards.join(", ")}
				</div>
			) : null}

			<div className="flex items-center gap-1.5 px-3.5 pb-3">
				<Button
					size="sm"
					variant="secondary"
					className="flex-1 justify-center"
					disabled={creating}
					onClick={() => void createLink()}
				>
					{creating ? <Spinner data-icon="inline-start" /> : <Link2Icon data-icon="inline-start" />}
					{ctaLabel}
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

/** Participants view: who is in this chat (humans + agents), unused links, and stop-sharing. */
export function ParticipantsBody({
	agent,
	session,
	share,
	inPanel = false,
	onClose,
}: {
	agent: string;
	session: string;
	share?: ConversationShareSummary;
	/** True when rendered inside CodePanel > Participants (removes popover height cap). */
	inPanel?: boolean;
	onClose: () => void;
}) {
	const s = useModel(store);
	const [busyId, setBusyId] = useState<string | undefined>();
	const [stopping, setStopping] = useState(false);

	const grants = (share?.grants ?? []).filter((g) => !g.target);
	const invites = (share?.invites ?? []).filter((inv) => !inv.target);
	const hostAgentMeta = s.agent(agent);
	const hostAgentInfo = hostAgentMeta ?? { id: agent };
	const roomAgents = share?.roomAgents ?? [];
	const extraHostAgents = roomAgents.filter((a) => a.owner === "host" && a.id !== agent);
	const guestAgents = roomAgents.filter((a) => a.owner === "guest");
	const hostHumanProfile: ParticipantProfile = {
		id: "host:you",
		name: "You",
		avatar: { id: "You", neutral: true },
		online: true,
		roleLabel: "Host · Owner",
	};
	const hostAgentProfile: ParticipantProfile = {
		id: `agent:host:${agent}`,
		name: agent,
		handle: agent,
		avatar: { id: agent, color: hostAgentMeta?.color, initials: hostAgentMeta?.initials, main: hostAgentMeta?.main },
		online: true,
		roleLabel: "Host agent",
		description: hostAgentMeta?.description,
	};

	const revokeGrant = async (id: string) => {
		setBusyId(id);
		try {
			await store.revokeShareGrant(id);
		} finally {
			setBusyId(undefined);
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

	const toggleExposedBoard = async (boardName: string, checked: boolean) => {
		const current = share?.exposedBoards ?? [];
		const next = checked
			? [...new Set([...current, boardName])]
			: current.filter((b) => b !== boardName);
		setBusyId(`board:${boardName}`);
		try {
			await store.setRoomExposedBoards(agent, session, next);
		} finally {
			setBusyId(undefined);
		}
	};

	const exposedBoards = share?.exposedBoards ?? [];
	const availableBoardNames = [
		...new Set([
			...(share?.availableAgentBoards ?? []).map((b) => b.name).filter(Boolean),
			...exposedBoards,
		]),
	];
	const roleOptions: Array<{ value: ShareRole; label: string }> = [
		{ value: "viewer", label: "Viewer" },
		{ value: "chat", label: "Chat" },
		{ value: "collaborator", label: "Collaborator" },
	];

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
				<div className={cn("flex flex-col gap-2.5 pt-1 pb-0.5", !inPanel && "max-h-64 overflow-y-auto")}>
					{/* Host human (You) */}
					<div className="flex items-center gap-2.5">
						<ParticipantHovercard profile={hostHumanProfile} side="left" align="start">
							<ParticipantAvatar avatar={hostHumanProfile.avatar} name={hostHumanProfile.name} size="default" online showStatus />
						</ParticipantHovercard>
						<div className="min-w-0 flex-1">
							<div className="truncate text-xs leading-4 font-medium text-foreground">You</div>
							<div className="truncate text-[11px] leading-4 text-muted-foreground">Host · Owner</div>
						</div>
					</div>

					{/* Host primary agent */}
					<div className="flex items-center gap-2.5">
						<ParticipantHovercard profile={hostAgentProfile} side="left" align="start">
							<AgentAvatar agent={hostAgentInfo} size="default">
								<AvatarBadge className="bg-add ring-popover" aria-label="Online" />
							</AgentAvatar>
						</ParticipantHovercard>
						<div className="min-w-0 flex-1">
							<div className="truncate text-xs leading-4 font-medium text-foreground">{agent}</div>
							<div className="truncate text-[11px] leading-4 text-muted-foreground">Host agent</div>
						</div>
					</div>

					{/* Other local host agents brought into this chat via @mention */}
					{extraHostAgents.map((a) => {
						const info = s.agent(a.id) ?? { id: a.id, color: a.color, initials: a.initials };
						const rowKey = `agent:host:${a.id}`;
						const profile: ParticipantProfile = {
							id: `agent:host:${a.id}`,
							name: a.id,
							handle: a.handle,
							avatar: { id: a.id, color: info.color, initials: info.initials, main: s.agent(a.id)?.main },
							online: true,
							roleLabel: "Your agent · in room",
							description: s.agent(a.id)?.description,
							actions: [
								{
									label: "Remove",
									variant: "destructive",
									disabled: busyId === rowKey,
									onClick: () => void removeAgent(a.id),
								},
							],
						};
						return (
							<div key={`host:${a.id}`} className="flex items-center gap-2.5">
								<ParticipantHovercard profile={profile} side="left" align="start">
									<AgentAvatar agent={info} size="default">
										<AvatarBadge className="bg-add ring-popover" aria-label="Online" />
									</AgentAvatar>
								</ParticipantHovercard>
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
						const profile: ParticipantProfile = {
							id: `agent:${a.grantId ?? "guest"}:${a.id}`,
							name: a.id,
							handle: a.handle,
							avatar: { id: a.id, color: a.color, initials: a.initials },
							online: a.online,
							roleLabel: `${a.ownerName}'s agent`,
							hostLabel: a.ownerName,
							meta: ["Sandboxed"],
							actions: [
								{
									label: "Remove",
									variant: "destructive",
									disabled: busyId === rowKey,
									onClick: () => void removeAgent(a.id, a.grantId),
								},
							],
						};
						return (
							<div key={`guest:${a.grantId}:${a.id}`} className="flex items-center gap-2.5">
								<ParticipantHovercard profile={profile} side="left" align="start">
									<AgentAvatar
										agent={{ id: a.id, color: a.color, initials: a.initials }}
										size="default"
									>
										<AvatarBadge
											className={cn("ring-popover", a.online ? "bg-add" : "bg-destructive")}
											aria-label={a.online ? "Online" : "Offline"}
										/>
									</AgentAvatar>
								</ParticipantHovercard>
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
					{grants.map((g) => {
						const roleText = g.ownerPeer ? "Owner peer" : roleLabel(g.role);
						const guestProfile: ParticipantProfile = {
							id: `guest:${g.id}`,
							name: g.device,
							avatar: { id: g.device, neutral: true },
							online: g.online,
							roleLabel: `${roleText} · ${g.online ? "Live now" : `Last seen ${ago(g.lastSeenAt)}`}`,
							actions: [
								{
									label: "Revoke",
									variant: "destructive",
									disabled: busyId === g.id,
									onClick: () => void revokeGrant(g.id),
								},
							],
						};
						return (
							<div key={g.id} className="flex items-center gap-2">
								<ParticipantHovercard profile={guestProfile} side="left" align="start">
									<Avatar size="default" className="rounded-lg after:rounded-lg">
										<AvatarFallback className="rounded-lg bg-secondary text-xs font-semibold text-secondary-foreground">
											{g.device.slice(0, 1).toUpperCase()}
										</AvatarFallback>
										<AvatarBadge
											className={cn("ring-popover", g.online ? "bg-add" : "bg-destructive")}
											aria-label={g.online ? "Online" : "Offline"}
										/>
									</Avatar>
								</ParticipantHovercard>
								<div className="min-w-0 flex-1">
									<div className="truncate text-xs leading-4 font-medium text-foreground">{g.device}</div>
									<div className="truncate text-[11px] leading-4 text-muted-foreground">
										{g.online ? "Live now" : `Last seen ${ago(g.lastSeenAt)}`}
									</div>
								</div>
								{g.ownerPeer ? (
									<Badge variant="secondary" className="shrink-0">
										Owner peer
									</Badge>
								) : (
									<Select
										items={roleOptions}
										value={g.role}
										disabled={busyId === `role:${g.id}` || busyId === g.id}
										onValueChange={(v) => {
											if (v === "viewer" || v === "chat" || v === "collaborator") {
												void updateGrantRole(g.id, v);
											}
										}}
									>
										<SelectTrigger size="sm" aria-label={`Role for ${g.device}`} className="h-7 shrink-0 text-xs">
											<SelectValue>{shortRoleLabel(g.role)}</SelectValue>
										</SelectTrigger>
										<SelectContent align="end" alignItemWithTrigger={false}>
											<SelectGroup>
												{roleOptions.map((o) => (
													<SelectItem key={o.value} value={o.value}>
														{o.label}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
								)}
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
						);
					})}

					{grants.length === 0 ? (
						<div className="text-xs text-muted-foreground">
							No guests have joined yet.
						</div>
					) : null}
				</div>
			</div>

			{availableBoardNames.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1.5 px-3.5 py-2.5" data-slot="exposed-boards">
						<div className="text-xs font-medium text-muted-foreground">
							Exposed boards
						</div>
						<div className="flex flex-col gap-1.5 pt-0.5">
							{availableBoardNames.map((boardName) => {
								const checked = exposedBoards.includes(boardName);
								const busy = busyId === `board:${boardName}`;
								return (
									<label
										key={boardName}
										className="flex cursor-pointer items-center gap-2 rounded-md py-0.5 text-xs text-foreground"
									>
										<Checkbox
											checked={checked}
											disabled={busy}
											onCheckedChange={(v) => void toggleExposedBoard(boardName, Boolean(v))}
										/>
										<span className="min-w-0 flex-1 truncate">{boardName}</span>
										<Badge variant="outline" className="shrink-0 text-[10px]">
											agent
										</Badge>
									</label>
								);
							})}
						</div>
					</div>
				</>
			) : null}

			{invites.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(invites.length, "active share link")}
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
												{inv.uses ? `${plural(inv.uses, "join")} · expires ${until(inv.expiresAt)}` : `Expires ${until(inv.expiresAt)}`}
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
						<SheetDescription>Share this chat live</SheetDescription>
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
				<TooltipContent side="top">Share this chat</TooltipContent>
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

/** Header participants chip: opens CodePanel > Participants (right of Agent) for this chat. */
export function ConversationShareControl({ agent, session }: { agent: string; session: string }) {
	const s = useModel(store);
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
	const panelActive = s.isCodeTabVisible("participants");

	return (
		<Button
			variant={panelActive ? "secondary" : "ghost"}
			size="xs"
			data-slot="share-pill"
			aria-expanded={panelActive}
			aria-label={`In this chat: ${label}`}
			onClick={() => store.toggleParticipants()}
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
}
