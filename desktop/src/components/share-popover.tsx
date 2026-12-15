// Compact header pill + Popover (desktop) / bottom Sheet (mobile) for managing a shared conversation.
// Hidden completely when a conversation has no active viewers or pending invites.
import { ClockIcon, CopyIcon, Link2Icon, Link2OffIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "cn";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ConversationShareSummary } from "../api.ts";
import { store, useModel } from "../model.ts";
import { anchorOf, canShareText, shareIcon, shareUrl } from "../share.ts";
import { ago, plural, until } from "../text.ts";

function ShareManagerBody({
	agent,
	session,
	share,
	onClose,
}: {
	agent: string;
	session: string;
	share: ConversationShareSummary;
	onClose: () => void;
}) {
	const [creating, setCreating] = useState(false);
	const [busyId, setBusyId] = useState<string | undefined>();
	const [stopping, setStopping] = useState(false);
	const canNativeShare = canShareText();
	const ShareGlyph = shareIcon();

	const createLink = async () => {
		if (creating) return;
		setCreating(true);
		try {
			await store.createAndCopyShareLink(agent, session);
		} finally {
			setCreating(false);
		}
	};

	const createAndNativeShare = async (el: HTMLButtonElement | null) => {
		if (creating) return;
		setCreating(true);
		try {
			const inv = await store.createAndCopyShareLink(agent, session);
			if (inv) {
				await shareUrl(inv.link, { title: store.titleOf(agent, session), anchor: anchorOf(el) });
			}
		} finally {
			setCreating(false);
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

	const stopAll = async () => {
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
			<div className="flex flex-col gap-0.5 px-3.5 pt-3 pb-2.5">
				<div className="font-medium text-foreground">Shared conversation</div>
				<div className="text-xs text-muted-foreground">Read-only P2P access to this conversation only.</div>
			</div>

			<div className="flex items-center gap-1.5 px-3.5 pb-3">
				<Button
					size="sm"
					variant="outline"
					className="flex-1 justify-center"
					disabled={creating}
					onClick={() => void createLink()}
				>
					{creating ? <Spinner data-icon="inline-start" /> : <Link2Icon data-icon="inline-start" />}
					Copy new share link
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
						<TooltipContent>Share link…</TooltipContent>
					</HoverTooltip>
				) : null}
			</div>

			{share.grants.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(share.grants.length, "paired browser")}
						</div>
						<div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pt-0.5">
							{share.grants.map((g) => (
								<div key={g.id} className="flex items-center gap-2 rounded-md py-0.5">
									<span
										className={cn(
											"size-2 shrink-0 rounded-full",
											g.online ? "bg-add" : "bg-muted-foreground/40",
										)}
										aria-hidden="true"
									/>
									<div className="min-w-0 flex-1">
										<div className="truncate text-xs font-medium text-foreground">{g.device}</div>
										<div className="truncate text-[11px] text-muted-foreground">
											{g.online ? "Live now" : `Last seen ${ago(g.lastSeenAt)}`}
										</div>
									</div>
									<Button
										variant="ghost"
										size="xs"
										disabled={busyId === g.id}
										className="shrink-0 text-muted-foreground hover:text-destructive"
										onClick={() => void revokeGrant(g.id)}
									>
										{busyId === g.id ? <Spinner /> : "Revoke"}
									</Button>
								</div>
							))}
						</div>
					</div>
				</>
			) : null}

			{share.invites.length > 0 ? (
				<>
					<Separator />
					<div className="flex flex-col gap-1 px-3.5 py-2.5">
						<div className="text-xs font-medium text-muted-foreground">
							{plural(share.invites.length, "pending link")}
						</div>
						<div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto pt-0.5">
							{share.invites.map((inv) => {
								const cachedLink = store.lastCreatedInviteLinks.get(inv.id);
								return (
									<div key={inv.id} className="flex items-center gap-2 rounded-md py-0.5">
										<ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
										<div className="min-w-0 flex-1">
											<div className="truncate text-xs font-medium text-foreground">Single-use link</div>
											<div className="truncate text-[11px] text-muted-foreground">
												Expires {until(inv.expiresAt)}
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
															onClick={() => void store.copyText(cachedLink, "Share link copied.")}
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
														aria-label="Cancel pending link"
														className="text-muted-foreground hover:text-destructive"
														onClick={() => void revokeInvite(inv.id)}
													/>
												}
											>
												{busyId === inv.id ? <Spinner /> : <XIcon />}
											</TooltipTrigger>
											<TooltipContent>Cancel link</TooltipContent>
										</HoverTooltip>
									</div>
								);
							})}
						</div>
					</div>
				</>
			) : null}

			<Separator />
			<div className="p-2">
				<Button
					variant="ghost"
					size="sm"
					disabled={stopping}
					className="w-full justify-start text-destructive hover:bg-destructive/10 hover:text-destructive"
					onClick={() => void stopAll()}
				>
					{stopping ? <Spinner data-icon="inline-start" /> : share.grants.length ? <Link2OffIcon data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
					Stop sharing
				</Button>
			</div>
		</div>
	);
}

/** Header pill + Popover/Sheet for an actively shared conversation. Renders nothing when unshared. */
export function ConversationShareControl({ agent, session }: { agent: string; session: string }) {
	const s = useModel(store);
	const isMobile = useIsMobile();
	const [open, setOpen] = useState(false);
	const share = s.shareOf(agent, session);
	const target = s.sharePopoverTarget;

	useEffect(() => {
		if (target && target.agent === agent && target.session === session) {
			store.sharePopoverTarget = undefined;
			setOpen(true);
		}
	}, [target, agent, session]);

	if (!share || (share.grants.length === 0 && share.invites.length === 0)) return null;

	const count = share.grants.length > 0 ? share.grants.length : share.invites.length;
	const hasOnline = share.onlineCount > 0;
	const label = share.grants.length > 0 ? `Shared · ${count}` : "Link pending";
	const ariaLabel =
		share.grants.length > 0
			? `Shared with ${plural(share.grants.length, "browser")} (${share.onlineCount} online). Manage sharing`
			: `${plural(share.invites.length, "pending share link")}. Manage sharing`;

	const trigger = (
		<Button
			variant="ghost"
			size="xs"
			data-slot="share-pill"
			aria-label={ariaLabel}
			className="h-6 shrink-0 gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2 text-xs text-muted-foreground hover:text-foreground"
		>
			{hasOnline ? (
				<span className="size-1.5 rounded-full bg-add" aria-hidden="true" />
			) : (
				<Link2Icon className="size-3!" aria-hidden="true" />
			)}
			<span className="hidden @xs:inline">{label}</span>
			<span className="tabular-nums @xs:hidden">{count}</span>
		</Button>
	);

	if (isMobile) {
		return (
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger render={trigger} />
				<SheetContent side="bottom" showCloseButton={false} className="gap-0 p-0 pb-[env(safe-area-inset-bottom)]">
					<SheetHeader className="sr-only">
						<SheetTitle>Shared conversation</SheetTitle>
						<SheetDescription>Manage read-only P2P viewers and pending links</SheetDescription>
					</SheetHeader>
					<ShareManagerBody agent={agent} session={session} share={share} onClose={() => setOpen(false)} />
				</SheetContent>
			</Sheet>
		);
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger render={trigger} />
			<PopoverContent align="end" className="w-80 p-0">
				<ShareManagerBody agent={agent} session={session} share={share} onClose={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}
