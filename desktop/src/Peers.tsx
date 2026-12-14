// Settings > Peers: unified peer management for Pine-to-Pine collaboration (WebRTC P2P, Bonjour LAN, direct SSH).
// One model for every peer — no human vs machine split. Every peer carries the same permission sheet:
// trust (untrusted ~u sandbox vs owner), exposed local agents, approval (ask vs auto), hourly quota, and file handoff.
import {
	ArrowLeftRightIcon,
	ChevronRightIcon,
	CopyIcon,
	ExternalLinkIcon,
	LaptopIcon,
	Link2Icon,
	MessageSquareIcon,
	PlusIcon,
	RefreshCwIcon,
	Share2Icon,
	SmartphoneIcon,
	TerminalIcon,
	Trash2Icon,
	TriangleAlertIcon,
	WifiIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";
import { useInterval } from "usehooks-ts";
import { AgentAvatar } from "@/components/agent-avatar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmButton } from "@/components/confirm-dialog";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { QrCode } from "@/components/qr-code";
import { toast } from "@/components/ui/toast";
import { api, type NearbyPeer, type PeerApproval, type PeerInvite, type PeerSummary, type PeerTrust } from "./api.ts";
import { isLocalHome, isPaired, isPeerHost, OFFICIAL_SERVICE } from "./machines.ts";
import { store, useModel } from "./model.ts";
import { CONTROL, Control, DialogFields, Disclosure, FLUSH_LIST, PICKER, Page, Section, SettingsDialog as DialogContent, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText } from "./text.ts";

const TRUST_ITEMS: Record<PeerTrust, string> = {
	untrusted: "Sandbox (~u)",
	owner: "Full trust (owner)",
};

const APPROVAL_ITEMS: Record<PeerApproval, string> = {
	ask: "Ask each request",
	auto: "Automatic",
};

function ttlLeft(expiresAt: number, now: number): string {
	const s = Math.max(0, Math.ceil((expiresAt - now) / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Derive a valid unique peer alias (`[a-z0-9-]`) from an SSH host or machine display name. */
export function peerAliasFromHost(host: string, displayName?: string, existing?: Iterable<string>): string {
	const raw = (displayName && displayName !== host ? displayName : host)
		.replace(/^[^@]+@/, "")
		.replace(/:\d+$/, "")
		.replace(/\.local$/i, "");
	const base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "peer";
	const taken = new Set(existing ?? []);
	if (!taken.has(base)) return base;
	for (let i = 2; i < 100; i++) {
		const candidate = `${base.slice(0, 25)}-${i}`;
		if (!taken.has(candidate)) return candidate;
	}
	return base;
}

export function PeersPage() {
	const s = useModel(store);
	const status = s.peersStatus;
	const [selected, setSelected] = useState<string>();
	const [inviteOpen, setInviteOpen] = useState(false);
	const [addOpen, setAddOpen] = useState(false);
	const [error, setError] = useState<string>();
	const [service, setService] = useState(status?.service ?? OFFICIAL_SERVICE);
	const [savingService, setSavingService] = useState(false);
	const field = useId();

	useEffect(() => {
		void s.refreshPeers();
	}, [s]);

	useEffect(() => {
		if (status?.service) setService(status.service);
	}, [status?.service]);

	const activePeer = selected ? status?.peers.find((p) => p.name === selected) : undefined;
	if (activePeer) {
		return (
			<PeerDetailView
				peer={activePeer}
				localAgents={s.agents.map((a) => a.id)}
				onBack={() => setSelected(undefined)}
				onChanged={(nextName) => {
					if (nextName !== undefined) setSelected(nextName);
					void s.refreshPeers();
				}}
				onRemoved={() => {
					setSelected(undefined);
					void s.refreshPeers();
				}}
				onOpenChat={(agentId) => void s.openPeerChat(`${agentId}@${activePeer.name}`)}
			/>
		);
	}

	const setPeerSetting = async (patch: { enabled?: boolean; visible?: boolean; service?: string }) => {
		setError(undefined);
		try {
			await api.peersSetSettings(patch);
			await s.refreshPeers();
		} catch (e) {
			setError(errText(e));
		}
	};

	const saveService = async () => {
		setSavingService(true);
		try {
			await setPeerSetting({ service });
			toast.add({ title: "Meeting service saved" });
		} finally {
			setSavingService(false);
		}
	};

	const enabled = Boolean(status?.enabled);
	const hostBadge = !enabled
		? { label: "off", variant: "secondary" as const }
		: status?.hostOnline
			? { label: "online", variant: "default" as const }
			: { label: "connecting", variant: "outline" as const };
	const lanPaused = Boolean(status?.lanPausedUntil && status.lanPausedUntil > Date.now());

	return (
		<Page
			title="Peers"
			lead="Connect this Pine to other Pine instances over P2P or SSH so your agents can delegate across machines and people."
			actions={
				<>
					<Button variant="outline" data-action="peers-invite" onClick={() => setInviteOpen(true)}>
						<Share2Icon data-icon="inline-start" />
						Invite
					</Button>
					<Button data-create="" data-action="peers-add" onClick={() => setAddOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						Add peer
					</Button>
				</>
			}
		>
			{error ? (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			) : null}

			{status && !status.webrtcAvailable ? (
				<Alert>
					<TriangleAlertIcon />
					<AlertTitle>P2P WebRTC unavailable</AlertTitle>
					<AlertDescription>
						{status.webrtcReason || "Optional WebRTC module is not installed. Direct SSH peers still work normally."}
					</AlertDescription>
				</Alert>
			) : null}

			<Section title="This Pine" data-find="peers-this">
				<SettingsRows>
					<Field orientation="horizontal">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-enabled`}>
								Peer-to-peer connection
								<Badge variant={hostBadge.variant} className="h-4">{hostBadge.label}</Badge>
							</FieldLabel>
							<FieldDescription>
								{status?.shortId ? `Identity ${status.shortId} · ` : ""}
								Accept direct peer-to-peer connections over WebRTC using your Ed25519 identity. When off, only SSH peers you dial are used.
							</FieldDescription>
						</FieldContent>
						<Switch
							id={`${field}-enabled`}
							data-slot="peers-enabled"
							checked={enabled}
							onCheckedChange={(v) => void setPeerSetting({ enabled: v })}
						/>
					</Field>

					<Field orientation="horizontal" data-disabled={!enabled ? true : undefined}>
						<FieldContent>
							<FieldLabel htmlFor={`${field}-visible`}>Visible on this network</FieldLabel>
							<FieldDescription>
								{lanPaused && status?.lanPausedUntil
									? `Paused until ${new Date(status.lanPausedUntil).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} after 3 refused pairing requests.`
									: "Advertise this Pine on your local network via Bonjour so nearby Pines can request to pair with a 4-digit confirmation code."}
							</FieldDescription>
						</FieldContent>
						<Switch
							id={`${field}-visible`}
							data-slot="peers-visible"
							checked={enabled && Boolean(status?.visible) && !lanPaused}
							disabled={!enabled}
							onCheckedChange={(v) => void setPeerSetting({ visible: v })}
						/>
					</Field>
				</SettingsRows>
			</Section>

			<Disclosure title="Advanced" about="WebRTC signaling service used for peer handshakes">
				<SettingsRows>
					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-service`}>Signaling service</FieldLabel>
							<FieldDescription>
								Used only to exchange WebRTC handshakes; all peer traffic is end-to-end encrypted and mutually authenticated with Ed25519.
							</FieldDescription>
						</FieldContent>
						<Control>
							<Input
								id={`${field}-service`}
								className={CONTROL}
								value={service}
								onChange={(e) => setService(e.target.value)}
								placeholder={OFFICIAL_SERVICE}
							/>
							<Button
								variant="outline"
								size="sm"
								disabled={savingService || service.trim() === (status?.service ?? "")}
								onClick={() => void saveService()}
							>
								Save
							</Button>
						</Control>
					</Field>
				</SettingsRows>
			</Disclosure>

			<Section title="Paired peers" data-find="peers-list" flush>
				{!status?.peers.length ? (
					<Empty className="py-8">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<Link2Icon />
							</EmptyMedia>
							<EmptyTitle>No paired peers yet</EmptyTitle>
							<EmptyDescription>
								Invite another Pine with a single-use link, pair a Pine on your local network, or connect your own machine over SSH.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup className={FLUSH_LIST}>
						{status.peers.map((p, idx) => (
							<Fragment key={p.name}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									variant="default"
									render={<button type="button" />}
									onClick={() => setSelected(p.name)}
									data-peer-row={p.name}
									media={
										<div className="relative flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
											<Link2Icon className="size-4" />
											<span
												aria-label={p.online ? "Online" : "Offline"}
												className={`absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-background ${p.online ? "bg-good" : "bg-muted-foreground/40"}`}
											/>
										</div>
									}
									title={
										<>
											{p.name}
											<Badge variant="outline">{p.transport === "ssh" ? "SSH" : "P2P"}</Badge>
											<Badge variant="secondary">
												{p.trust === "owner" ? "Full trust" : "Sandbox (~u)"}
											</Badge>
											{p.approval === "ask" ? <Badge variant="outline">Ask</Badge> : null}
										</>
									}
									description={
										<>
											{p.remoteAgents.length
												? `Remote: ${p.remoteAgents.map((a) => `${a.id}@${p.name}`).join(", ")}`
												: p.transport === "ssh" && p.sshHost
													? `SSH ${p.sshHost}`
													: `ID ${p.shortId}`}
											{" · "}
											Exposes: {p.agents.length ? p.agents.join(", ") : "none"}
										</>
									}
									actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
								/>
							</Fragment>
						))}
					</ItemGroup>
				)}
			</Section>

			{status?.invites.length ? (
				<Section title="Pending invites" flush>
					<PendingInvitesList
						invites={status.invites}
						onRevoke={async (id) => {
							await api.peersRevokeInvite(id);
							await s.refreshPeers();
						}}
					/>
				</Section>
			) : null}

			<InvitePeerDialog
				open={inviteOpen}
				onOpenChange={setInviteOpen}
				localAgents={s.agents.map((a) => a.id)}
				onCreated={() => void s.refreshPeers()}
			/>
			<AddPeerDialog
				open={addOpen}
				onOpenChange={setAddOpen}
				localAgents={s.agents.map((a) => a.id)}
				onAdded={(peer) => {
					void s.refreshPeers();
					toast.add({ title: `Paired peer "${peer.name}"` });
				}}
			/>
		</Page>
	);
}

export function PendingInvitesList({ invites, onRevoke }: { invites: PeerInvite[]; onRevoke: (id: string) => Promise<void> }) {
	const [now, setNow] = useState(() => Date.now());
	useInterval(() => setNow(Date.now()), 1000);
	return (
		<ItemGroup className={FLUSH_LIST}>
			{invites.map((inv, idx) => (
				<Fragment key={inv.id}>
					{idx > 0 ? <ItemSeparator className="my-0" /> : null}
					<SettingsItem
						variant="default"
						title={
							<>
								{inv.name}
								<Badge variant="secondary">
									{inv.trust === "owner" ? "Full trust" : "Sandbox (~u)"}
								</Badge>
							</>
						}
						description={
							<>
								Expires in <span className="font-mono tabular-nums">{ttlLeft(inv.expiresAt, now)}</span> · Exposes: {inv.agents.length ? inv.agents.join(", ") : "none"}
							</>
						}
						actions={
							<Button variant="ghost" size="sm" onClick={() => void onRevoke(inv.id)}>
								Revoke
							</Button>
						}
					/>
				</Fragment>
			))}
		</ItemGroup>
	);
}

export function PeerDetailView({
	peer,
	localAgents,
	onBack,
	onChanged,
	onRemoved,
	onOpenChat,
	backLabel = "Pair",
	switchHost,
	isActive = false,
	canOpenWindow = false,
	onSwitch,
	onOpenWindow,
	onForgetHost,
}: {
	peer: PeerSummary;
	localAgents: string[];
	onBack: () => void;
	onChanged: (nextName?: string) => void;
	onRemoved: () => void;
	onOpenChat: (agentId: string) => void;
	backLabel?: string;
	switchHost?: string;
	isActive?: boolean;
	canOpenWindow?: boolean;
	onSwitch?: () => void;
	onOpenWindow?: () => void;
	onForgetHost?: (host: string) => Promise<void>;
}) {
	const [alias, setAlias] = useState(peer.name);
	const [trust, setTrust] = useState<PeerTrust>(peer.trust);
	const [approval, setApproval] = useState<PeerApproval>(peer.approval);
	const [rateLimit, setRateLimit] = useState(String(peer.rateLimit));
	const [files, setFiles] = useState(peer.files);
	const [agents, setAgents] = useState<string[]>(peer.agents);
	const [saving, setSaving] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string>();
	const field = useId();

	useEffect(() => {
		setAlias(peer.name);
		setTrust(peer.trust);
		setApproval(peer.approval);
		setRateLimit(String(peer.rateLimit));
		setFiles(peer.files);
		setAgents(peer.agents);
	}, [peer]);

	const allAgentsChecked = agents.includes("*");

	const toggleAgent = (id: string) => {
		if (id === "*") {
			setAgents(allAgentsChecked ? [] : ["*"]);
			return;
		}
		const base = allAgentsChecked ? [...localAgents] : [...agents];
		const next = base.includes(id) ? base.filter((a) => a !== id) : [...base, id];
		setAgents(next);
	};

	const applyPreset = async (next: PeerTrust) => {
		if (next === peer.trust && !dirty) return;
		setSaving(true);
		setError(undefined);
		const nextApproval: PeerApproval = next === "owner" ? "auto" : "ask";
		const nextRate = next === "owner" ? 0 : 20;
		const nextFiles = next === "owner";
		const nextAgents = next === "owner" ? ["*"] : peer.agents.includes("*") ? localAgents.slice(0, 1) : peer.agents;
		setTrust(next);
		setApproval(nextApproval);
		setRateLimit(String(nextRate));
		setFiles(nextFiles);
		setAgents(nextAgents);
		try {
			const res = await api.peersUpdate({
				name: peer.name,
				trust: next,
				approval: nextApproval,
				rateLimit: nextRate,
				files: nextFiles,
				agents: nextAgents,
			});
			toast.add({ title: next === "owner" ? `Set ${peer.name} as your computer` : `Set ${peer.name} as sandboxed` });
			onChanged(res.peer.name);
		} catch (e) {
			setError(errText(e));
		} finally {
			setSaving(false);
		}
	};

	const save = async () => {
		setSaving(true);
		setError(undefined);
		try {
			const rate = Math.max(0, Math.floor(Number(rateLimit) || 0));
			const res = await api.peersUpdate({
				name: peer.name,
				...(alias.trim() && alias.trim() !== peer.name ? { rename: alias.trim() } : {}),
				trust,
				approval,
				rateLimit: rate,
				files,
				agents,
			});
			toast.add({ title: "Permissions saved" });
			onChanged(res.peer.name);
		} catch (e) {
			setError(errText(e));
		} finally {
			setSaving(false);
		}
	};

	const refresh = async () => {
		setRefreshing(true);
		setError(undefined);
		try {
			await api.peersRefresh(peer.name);
			onChanged();
			toast.add({ title: "Agents refreshed" });
		} catch (e) {
			setError(errText(e));
		} finally {
			setRefreshing(false);
		}
	};

	const remove = async () => {
		await api.peersRemove(peer.name);
		if (switchHost && !isPeerHost(switchHost) && onForgetHost) {
			await onForgetHost(switchHost).catch(() => {});
		}
		toast.add({ title: `Unpaired ${peer.name}` });
		onRemoved();
	};

	const dirty =
		alias.trim() !== peer.name ||
		trust !== peer.trust ||
		approval !== peer.approval ||
		Math.max(0, Math.floor(Number(rateLimit) || 0)) !== peer.rateLimit ||
		files !== peer.files ||
		agents.join(",") !== peer.agents.join(",");

	const isCustomPermissions =
		peer.trust === "owner"
			? peer.approval !== "auto" || peer.rateLimit !== 0 || !peer.files || !peer.agents.includes("*")
			: peer.approval !== "ask" || peer.rateLimit !== 20 || peer.files;

	const canSwitch = Boolean(onSwitch && (peer.trust === "owner" || (switchHost && !isPeerHost(switchHost))));
	const transportLine =
		peer.transport === "ssh"
			? `SSH (${peer.sshHost ?? ""})`
			: "Direct P2P";

	return (
		<Page
			back={{ label: backLabel, onClick: onBack }}
			title={
				<span className="flex items-center gap-2">
					<span className="relative flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
						<LaptopIcon className="size-3.5" />
						<span
							aria-label={peer.online ? "Online" : "Offline"}
							className={`absolute right-0 bottom-0 size-2 rounded-full ring-2 ring-background ${peer.online ? "bg-good" : "bg-muted-foreground/40"}`}
						/>
					</span>
					<span>{peer.name}</span>
					{isActive ? <Badge>Active</Badge> : null}
				</span>
			}
			lead={`${peer.online ? "Online" : "Offline"} · ${transportLine} · ID ${peer.shortId}`}
			actions={
				canSwitch ? (
					<div className="flex items-center gap-2">
						{!isActive ? (
							<Button size="sm" data-action="switch-computer" onClick={onSwitch}>
								<ArrowLeftRightIcon data-icon="inline-start" />
								Switch
							</Button>
						) : null}
						{canOpenWindow && onOpenWindow ? (
							<Button variant="outline" size="sm" data-action="new-window" onClick={onOpenWindow}>
								<ExternalLinkIcon data-icon="inline-start" />
								New window
							</Button>
						) : null}
					</div>
				) : peer.remoteAgents.length ? (
					<Button variant="outline" size="sm" data-action="open-conversation" onClick={() => onOpenChat(peer.remoteAgents[0].id)}>
						<MessageSquareIcon data-icon="inline-start" />
						Chat
					</Button>
				) : undefined
			}
		>
			{error ? (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertDescription>{error}</AlertDescription>
				</Alert>
			) : null}

			<Section
				title={`Agents on ${peer.name}`}
				actions={
					<Button variant="outline" size="sm" disabled={refreshing} onClick={() => void refresh()}>
						<RefreshCwIcon data-icon="inline-start" className={refreshing ? "animate-spin" : undefined} />
						Refresh
					</Button>
				}
				flush={peer.remoteAgents.length > 0}
			>
				{!peer.remoteAgents.length ? (
					<Empty className="border-0 py-6">
						<EmptyHeader>
							<EmptyTitle>No agents available</EmptyTitle>
							<EmptyDescription>
								{peer.online
									? `${peer.name} has not shared any agents with this computer yet.`
									: `${peer.name} is currently offline or has not shared any agents yet.`}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup className={FLUSH_LIST}>
						{peer.remoteAgents.map((ra, idx) => (
							<Fragment key={ra.id}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									variant="default"
									media={<AgentAvatar agent={{ id: `${ra.id}@${peer.name}` }} size="sm" />}
									title={<span className="font-mono text-xs">{`${ra.id}@${peer.name}`}</span>}
									description={ra.description}
									actions={
										<Button variant="outline" size="sm" onClick={() => onOpenChat(ra.id)}>
											<MessageSquareIcon data-icon="inline-start" />
											Chat
										</Button>
									}
								/>
							</Fragment>
						))}
					</ItemGroup>
				)}
			</Section>

			<Section title="Access">
				<div className="grid grid-cols-1 gap-3 @md/settings:grid-cols-2">
					<button
						type="button"
						disabled={saving}
						data-slot="trust-owner"
						aria-pressed={trust === "owner"}
						onClick={() => void applyPreset("owner")}
						className={`flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors ${
							trust === "owner" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
						}`}
					>
						<div className="flex w-full items-center justify-between gap-2">
							<span className="font-medium">My computer</span>
							{trust === "owner" ? <Badge>Selected</Badge> : null}
						</div>
						<p className="text-xs text-muted-foreground">
							Switch to this computer, use all agents, and send files without asking.
						</p>
					</button>
					<button
						type="button"
						disabled={saving}
						data-slot="trust-untrusted"
						aria-pressed={trust === "untrusted"}
						onClick={() => void applyPreset("untrusted")}
						className={`flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors ${
							trust === "untrusted" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
						}`}
					>
						<div className="flex w-full items-center justify-between gap-2">
							<span className="font-medium">Someone else</span>
							{trust === "untrusted" ? <Badge variant="secondary">Selected</Badge> : null}
						</div>
						<p className="text-xs text-muted-foreground">
							Runs incoming tasks in your sandbox, asks before acting, and limits shared agents.
						</p>
					</button>
				</div>
			</Section>

			<Disclosure
				title="Customize permissions"
				about="Rename this computer, choose which local agents it can call, or adjust approvals and limits."
				openWhen={isCustomPermissions}
			>
				<SettingsRows>
					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-alias`}>Name</FieldLabel>
							<FieldDescription>Used in agent addresses like dev@{alias || peer.name}.</FieldDescription>
						</FieldContent>
						<Control>
							<Input id={`${field}-alias`} className={CONTROL} value={alias} onChange={(e) => setAlias(e.target.value)} />
						</Control>
					</Field>

					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-approval`}>Incoming requests</FieldLabel>
							<FieldDescription>
								Ask pauses each incoming request in Needs you before running. Automatic runs immediately.
							</FieldDescription>
						</FieldContent>
						<Control>
							<Select value={approval} items={APPROVAL_ITEMS} onValueChange={(v) => v && setApproval(v as PeerApproval)}>
								<SelectTrigger id={`${field}-approval`} className={PICKER}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="ask">{APPROVAL_ITEMS.ask}</SelectItem>
										<SelectItem value="auto">{APPROVAL_ITEMS.auto}</SelectItem>
									</SelectGroup>
								</SelectContent>
							</Select>
						</Control>
					</Field>

					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-rate`}>Hourly quota</FieldLabel>
							<FieldDescription>
								{peer.usage} request{peer.usage === 1 ? "" : "s"} in the last hour. Set 0 for unlimited.
							</FieldDescription>
						</FieldContent>
						<Control>
							<Input
								id={`${field}-rate`}
								type="number"
								min={0}
								className={CONTROL}
								value={rateLimit}
								onChange={(e) => setRateLimit(e.target.value)}
							/>
						</Control>
					</Field>

					<Field orientation="horizontal">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-files`}>Allow file handoff</FieldLabel>
							<FieldDescription>
								Permit sending and receiving files with agents on this computer.
							</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-files`} checked={files} onCheckedChange={setFiles} />
					</Field>

					<FieldSet>
						<FieldLegend variant="label">Local agents exposed to {peer.name}</FieldLegend>
						<FieldDescription>Choose which of your local agents {peer.name} may call.</FieldDescription>
						<div className="flex flex-col gap-2 pt-1">
							<label className="flex items-center gap-2 text-sm">
								<Checkbox checked={allAgentsChecked} onCheckedChange={() => toggleAgent("*")} />
								<span>All local agents (*)</span>
							</label>
							{!allAgentsChecked
								? localAgents.map((id) => (
										<label key={id} className="flex items-center gap-2 text-sm">
											<Checkbox checked={agents.includes(id)} onCheckedChange={() => toggleAgent(id)} />
											<span className="font-mono text-xs">{id}</span>
										</label>
									))
								: null}
						</div>
					</FieldSet>

					<div className="flex justify-end pt-1">
						<Button size="sm" disabled={saving || !dirty} onClick={() => void save()}>
							Save changes
						</Button>
					</div>
				</SettingsRows>
			</Disclosure>

			<Section>
				<Field orientation="responsive">
					<FieldContent className="min-w-0">
						<FieldTitle>Unpair &amp; forget</FieldTitle>
						<FieldDescription>
							Disconnects {peer.name} immediately and removes it from this computer.
						</FieldDescription>
					</FieldContent>
					<Control>
						<ConfirmButton
							variant="destructive"
							label={<><Trash2Icon data-icon="inline-start" />Unpair &amp; forget</>}
							title={`Unpair ${peer.name}?`}
							description={`Disconnects ${peer.name} immediately and removes it from your paired computers.`}
							confirmLabel="Unpair & forget"
							onConfirm={() => void remove()}
						/>
					</Control>
				</Field>
			</Section>
		</Page>
	);
}

export function InvitePeerDialog({
	open,
	onOpenChange,
	localAgents,
	onCreated,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	localAgents: string[];
	onCreated: () => void;
}) {
	const [name, setName] = useState("");
	const [trust, setTrust] = useState<PeerTrust>("untrusted");
	const [approval, setApproval] = useState<PeerApproval>("ask");
	const [rateLimit, setRateLimit] = useState("20");
	const [files, setFiles] = useState(false);
	const [agents, setAgents] = useState<string[]>(localAgents.slice(0, 1));
	const [created, setCreated] = useState<(PeerInvite & { link: string }) | undefined>();
	const [error, setError] = useState<string>();
	const [now, setNow] = useState(() => Date.now());
	const field = useId();

	useInterval(() => setNow(Date.now()), open && created ? 1000 : null);

	useEffect(() => {
		if (!open) {
			setCreated(undefined);
			setError(undefined);
		}
	}, [open]);

	const onTrustChange = (next: PeerTrust) => {
		setTrust(next);
		if (next === "owner") {
			setApproval("auto");
			setRateLimit("0");
			setFiles(true);
			setAgents(["*"]);
		} else {
			setApproval("ask");
			setRateLimit("20");
			setFiles(false);
			setAgents(localAgents.slice(0, 1));
		}
	};

	const generate = async () => {
		setError(undefined);
		try {
			const res = await api.peersInvite({
				name: name.trim(),
				trust,
				approval,
				rateLimit: Math.max(0, Math.floor(Number(rateLimit) || 0)),
				files,
				agents,
			});
			setCreated(res.invite);
			onCreated();
		} catch (e) {
			setError(errText(e));
		}
	};

	const copyLink = async () => {
		if (!created) return;
		await navigator.clipboard.writeText(created.link);
		toast.add({ title: "Invite link copied" });
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Invite a peer</DialogTitle>
					<DialogDescription>
						Generate a single-use P2P invite link valid for 10 minutes.
					</DialogDescription>
				</DialogHeader>

				{created ? (
					<>
						<div className="flex flex-col items-center gap-4 py-2">
							<QrCode value={created.link} label="Peer invite QR code" className="w-full max-w-52 rounded-lg" />
							<InputGroup>
								<InputGroupInput readOnly value={created.link} aria-label="Peer invite link" className="font-mono text-xs" />
								<InputGroupAddon align="inline-end">
									<InputGroupButton size="icon-xs" aria-label="Copy invite link" onClick={() => void copyLink()}>
										<CopyIcon />
									</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							<p className="text-xs text-muted-foreground">
								Single-use · expires in <span className="font-mono tabular-nums">{ttlLeft(created.expiresAt, now)}</span>
							</p>
						</div>
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button>
							<Button onClick={() => void copyLink()}>
								<CopyIcon data-icon="inline-start" />
								Copy link
							</Button>
						</DialogFooter>
					</>
				) : (
					<>
						<DialogFields>
							{error ? <FieldError>{error}</FieldError> : null}
							<Field>
								<FieldLabel htmlFor={`${field}-name`}>Peer alias</FieldLabel>
								<Input
									id={`${field}-name`}
									placeholder="alice, mac-mini…"
									value={name}
									onChange={(e) => setName(e.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-trust`}>Trust level</FieldLabel>
								<Select value={trust} items={TRUST_ITEMS} onValueChange={(v) => v && onTrustChange(v as PeerTrust)}>
									<SelectTrigger id={`${field}-trust`} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											<SelectItem value="untrusted">{TRUST_ITEMS.untrusted}</SelectItem>
											<SelectItem value="owner">{TRUST_ITEMS.owner}</SelectItem>
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-approval`}>Incoming requests</FieldLabel>
								<Select value={approval} items={APPROVAL_ITEMS} onValueChange={(v) => v && setApproval(v as PeerApproval)}>
									<SelectTrigger id={`${field}-approval`} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											<SelectItem value="ask">{APPROVAL_ITEMS.ask}</SelectItem>
											<SelectItem value="auto">{APPROVAL_ITEMS.auto}</SelectItem>
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
							<FieldSet>
								<FieldLegend variant="label">Local agents to expose</FieldLegend>
								<div className="flex flex-col gap-1.5 pt-1">
									<label className="flex items-center gap-2 text-sm">
										<Checkbox
											checked={agents.includes("*")}
											onCheckedChange={() => setAgents(agents.includes("*") ? [] : ["*"])}
										/>
										<span>All local agents (*)</span>
									</label>
									{!agents.includes("*")
										? localAgents.map((id) => (
												<label key={id} className="flex items-center gap-2 text-sm">
													<Checkbox
														checked={agents.includes(id)}
														onCheckedChange={() =>
															setAgents(agents.includes(id) ? agents.filter((a) => a !== id) : [...agents, id])
														}
													/>
													<span className="font-mono text-xs">{id}</span>
												</label>
											))
										: null}
								</div>
							</FieldSet>
						</DialogFields>
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
							<Button disabled={!name.trim()} onClick={() => void generate()}>Generate invite</Button>
						</DialogFooter>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function AddPeerDialog({
	open,
	onOpenChange,
	localAgents,
	onAdded,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	localAgents: string[];
	onAdded: (peer: PeerSummary) => void;
}) {
	const s = useModel(store);
	const [tab, setTab] = useState("link");
	const [link, setLink] = useState("");
	const [alias, setAlias] = useState("");
	const [sshHost, setSshHost] = useState("");
	const [sshName, setSshName] = useState("");
	const [sshTrust, setSshTrust] = useState<PeerTrust>("owner");
	const [polledNearby, setPolledNearby] = useState<NearbyPeer[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const field = useId();

	const liveNearby = s.peersStatus?.nearby ?? [];
	const nearby = liveNearby.length ? liveNearby : polledNearby;
	const pairedSshHosts = new Set((s.peersStatus?.peers ?? []).map((p) => p.sshHost).filter(Boolean));
	const pairedNames = (s.peersStatus?.peers ?? []).map((p) => p.name);
	const savedSshHosts = s.prefs.hosts.filter((h) => !isLocalHome(h) && !isPaired(h) && !h.startsWith("wsl:") && !pairedSshHosts.has(h));

	useEffect(() => {
		if (!open) {
			setError(undefined);
			setBusy(false);
			return;
		}
		if (tab === "nearby") {
			void api.peersNearby().then((r) => setPolledNearby(r.peers)).catch(() => {});
		}
	}, [open, tab]);

	const joinByLink = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const res = await api.peersJoin({ link: link.trim(), ...(alias.trim() ? { name: alias.trim() } : {}) });
			onAdded(res.peer);
			onOpenChange(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const [pairingId, setPairingId] = useState<string>();

	const pairNearby = async (n: NearbyPeer) => {
		setBusy(true);
		setPairingId(n.peerId);
		setError(undefined);
		try {
			const res = await api.peersPairNearby({ peerId: n.peerId, service: n.service, nonce: n.nonce });
			onAdded(res.peer);
			onOpenChange(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setPairingId(undefined);
			setBusy(false);
		}
	};

	const addSsh = async (host = sshHost.trim(), name = sshName.trim(), trust = sshTrust) => {
		setBusy(true);
		setError(undefined);
		try {
			const res = await api.peersAdd({
				name,
				sshHost: host,
				trust,
				agents: trust === "owner" ? ["*"] : [],
			});
			onAdded(res.peer);
			onOpenChange(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Add a Pine</DialogTitle>
					<DialogDescription>
						Join with an invite link, pair a Pine on your network, or connect a machine over SSH.
					</DialogDescription>
				</DialogHeader>

				{error ? <FieldError>{error}</FieldError> : null}

				<Tabs value={tab} onValueChange={(v) => v && setTab(v)} className="min-w-0 gap-3">
					<TabsList className="w-full">
						<TabsTrigger value="link">Invite link</TabsTrigger>
						<TabsTrigger value="nearby">Nearby</TabsTrigger>
						<TabsTrigger value="ssh">SSH</TabsTrigger>
					</TabsList>

					<TabsContent value="link" className="flex flex-col gap-4">
						<DialogFields>
							<Field>
								<FieldLabel htmlFor={`${field}-link`}>Invite link</FieldLabel>
								<Input
									id={`${field}-link`}
									placeholder="pine://peer#…"
									value={link}
									onChange={(e) => setLink(e.target.value)}
								/>
								<FieldDescription>
									Joining exposes none of your local agents by default; you can expose agents afterward in peer settings.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-alias`}>Alias (optional)</FieldLabel>
								<Input
									id={`${field}-alias`}
									placeholder="alice"
									value={alias}
									onChange={(e) => setAlias(e.target.value)}
								/>
							</Field>
						</DialogFields>
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
							<Button disabled={busy || !link.trim()} onClick={() => void joinByLink()}>Join Pine</Button>
						</DialogFooter>
					</TabsContent>

					<TabsContent value="nearby" className="flex flex-col gap-4">
						{!nearby.length ? (
							<Empty className="py-6">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<WifiIcon />
									</EmptyMedia>
									<EmptyTitle>No Pines spotted nearby</EmptyTitle>
									<EmptyDescription>
										Turn on &ldquo;Visible on this network&rdquo; on the other Pine, then refresh.
									</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : (
							<ItemGroup className="gap-2">
								{nearby.map((n) => {
									const outgoing = (s.peersStatus?.lanOutgoing ?? s.peerLanOutgoing).find((o) => o.peerId === n.peerId);
									const isPairing = pairingId === n.peerId || Boolean(outgoing);
									return (
										<SettingsItem
											key={n.peerId}
											title={`Pine ${n.shortId}`}
											description={
												outgoing?.code ? (
													<>
														Confirm code{" "}
														<span data-slot="peer-outgoing-sas-code" className="font-mono font-semibold tracking-widest tabular-nums text-foreground select-text">
															{outgoing.code}
														</span>{" "}
														on the other Pine and press Allow.
													</>
												) : isPairing ? (
													`Connecting to Pine ${n.shortId}…`
												) : (
													n.service
												)
											}
											actions={
												<Button size="sm" disabled={busy || isPairing} onClick={() => void pairNearby(n)}>
													{isPairing ? <Spinner data-icon="inline-start" /> : null}
													{isPairing ? (outgoing?.code ? "Waiting…" : "Connecting…") : "Pair"}
												</Button>
											}
										/>
									);
								})}
							</ItemGroup>
						)}
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
							<Button
								variant="outline"
								onClick={() => void api.peersNearby().then((r) => (setPolledNearby(r.peers), void s.refreshPeers())).catch(() => {})}
							>
								<RefreshCwIcon data-icon="inline-start" />
								Refresh
							</Button>
						</DialogFooter>
					</TabsContent>

					<TabsContent value="ssh" className="flex flex-col gap-4">
						{savedSshHosts.length ? (
							<FieldSet>
								<FieldLegend variant="label">Already in your machines</FieldLegend>
								<ItemGroup className="gap-2 pt-1">
									{savedSshHosts.map((h) => {
										const suggested = peerAliasFromHost(h, s.nameOf(h), pairedNames);
										return (
											<SettingsItem
												key={h}
												title={s.nameOf(h)}
												description={s.nameOf(h) !== h ? h : "SSH"}
												actions={
													<Button size="sm" disabled={busy} onClick={() => void addSsh(h, suggested, "owner")}>
														Pair
													</Button>
												}
											/>
										);
									})}
								</ItemGroup>
							</FieldSet>
						) : null}
						<DialogFields>
							<Field>
								<FieldLabel htmlFor={`${field}-ssh-name`}>Peer alias</FieldLabel>
								<Input
									id={`${field}-ssh-name`}
									placeholder="mm"
									value={sshName}
									onChange={(e) => setSshName(e.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-ssh-host`}>SSH host</FieldLabel>
								<Input
									id={`${field}-ssh-host`}
									placeholder="mm or user@host"
									value={sshHost}
									onChange={(e) => setSshHost(e.target.value)}
								/>
								<FieldDescription>
									Uses your SSH keys to run <code>pine peer stdio</code> on the remote machine.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-ssh-trust`}>Trust level</FieldLabel>
								<Select value={sshTrust} items={TRUST_ITEMS} onValueChange={(v) => v && setSshTrust(v as PeerTrust)}>
									<SelectTrigger id={`${field}-ssh-trust`} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											<SelectItem value="owner">{TRUST_ITEMS.owner}</SelectItem>
											<SelectItem value="untrusted">{TRUST_ITEMS.untrusted}</SelectItem>
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
							{localAgents.length > 0 && sshTrust === "owner" ? (
								<p className="text-xs text-muted-foreground">Exposes all local agents (*) by default for full trust.</p>
							) : null}
						</DialogFields>
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
							<Button disabled={busy || !sshName.trim() || !sshHost.trim()} onClick={() => void addSsh()}>Connect</Button>
						</DialogFooter>
					</TabsContent>
				</Tabs>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Single unified `+ Pair` dialog for Settings > Pair:
 * - Computer: nearby Pines on this network, paste an invite link, or discreet SSH fallback (saves + pairs in one step)
 * - Phone: QR / browser pairing (auto-enables browser access if off)
 * - Invite: generate a single-use QR + link with simple My computer / Someone else choice
 */
export function PairDialog({
	open,
	onOpenChange,
	localAgents,
	nearby,
	scanning,
	pairingId,
	hasAccess,
	accessOn,
	onScan,
	onPairNearby,
	onAddSsh,
	onPairPhone,
	onPaired,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	localAgents: string[];
	nearby: NearbyPeer[];
	scanning: boolean;
	pairingId?: string;
	hasAccess: boolean;
	accessOn: boolean;
	onScan: () => Promise<void>;
	onPairNearby: (peer: NearbyPeer, trust: PeerTrust) => Promise<void>;
	onAddSsh: (sshHost: string) => Promise<void>;
	onPairPhone: () => Promise<void>;
	onPaired: () => void;
}) {
	const [tab, setTab] = useState("computer");
	const [myComputer, setMyComputer] = useState(true);
	const [link, setLink] = useState("");
	const [showSsh, setShowSsh] = useState(false);
	const [sshHost, setSshHost] = useState("");
	const [inviteName, setInviteName] = useState("");
	const [inviteTrust, setInviteTrust] = useState<PeerTrust>("untrusted");
	const [created, setCreated] = useState<(PeerInvite & { link: string }) | undefined>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const [now, setNow] = useState(() => Date.now());
	const field = useId();

	useInterval(() => setNow(Date.now()), open && created ? 1000 : null);

	useEffect(() => {
		if (!open) {
			setTab("computer");
			setLink("");
			setShowSsh(false);
			setSshHost("");
			setInviteName("");
			setInviteTrust("untrusted");
			setCreated(undefined);
			setError(undefined);
			setBusy(false);
		} else {
			void onScan();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const joinInvite = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const trust: PeerTrust = myComputer ? "owner" : "untrusted";
			const res = await api.peersJoin({
				link: link.trim(),
				trust,
				...(trust === "owner" ? { approval: "auto", rateLimit: 0, files: true, agents: ["*"] } : {}),
			});
			toast.add({ title: `Paired ${res.peer.name}` });
			onPaired();
			onOpenChange(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const connectSsh = async () => {
		setBusy(true);
		setError(undefined);
		try {
			await onAddSsh(sshHost.trim());
			onOpenChange(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const generateInvite = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const isOwner = inviteTrust === "owner";
			const res = await api.peersInvite({
				name: inviteName.trim(),
				trust: inviteTrust,
				approval: isOwner ? "auto" : "ask",
				rateLimit: isOwner ? 0 : 20,
				files: isOwner,
				agents: isOwner ? ["*"] : localAgents.slice(0, 1),
			});
			setCreated(res.invite);
			onPaired();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const copyInvite = async () => {
		if (!created) return;
		await navigator.clipboard.writeText(created.link);
		toast.add({ title: "Invite link copied" });
	};

	const startPhonePairing = async () => {
		setBusy(true);
		setError(undefined);
		try {
			onOpenChange(false);
			await onPairPhone();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Pair</DialogTitle>
					<DialogDescription>
						Connect another computer, a phone or browser, or invite someone else.
					</DialogDescription>
				</DialogHeader>

				<Tabs value={tab} onValueChange={(v) => { setTab(v); setError(undefined); }}>
					<TabsList className="w-full">
						<TabsTrigger value="computer" className="flex-1">Computer</TabsTrigger>
						{hasAccess ? <TabsTrigger value="phone" className="flex-1">Phone / web</TabsTrigger> : null}
						<TabsTrigger value="invite" className="flex-1">Invite</TabsTrigger>
					</TabsList>

					<TabsContent value="computer">
						<DialogFields>
							{error ? <FieldError>{error}</FieldError> : null}

							<div className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2">
									<span className="text-xs font-medium text-muted-foreground">Nearby on this network</span>
									<Button
										variant="ghost"
										size="xs"
										disabled={scanning}
										onClick={() => void onScan()}
									>
										<RefreshCwIcon data-icon="inline-start" className={scanning ? "animate-spin" : undefined} />
										{scanning ? "Scanning…" : "Refresh"}
									</Button>
								</div>
								{nearby.length > 0 ? (
									<div className="rounded-lg border">
										<ItemGroup className={FLUSH_LIST}>
											{nearby.map((n, idx) => (
												<Fragment key={n.peerId}>
													{idx > 0 ? <ItemSeparator className="my-0" /> : null}
													<SettingsItem
														variant="default"
														media={<WifiIcon />}
														mediaVariant="icon"
														title={`Pine ${n.shortId}`}
														description="Found on this network"
														actions={
															<Button
																size="sm"
																variant="outline"
																disabled={pairingId === n.peerId}
																onClick={() => {
																	onOpenChange(false);
																	void onPairNearby(n, myComputer ? "owner" : "untrusted");
																}}
															>
																{pairingId === n.peerId ? <Spinner data-icon="inline-start" /> : null}
																Pair
															</Button>
														}
													/>
												</Fragment>
											))}
										</ItemGroup>
									</div>
								) : (
									<p className="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
										{scanning
											? "Looking for nearby computers running Pine…"
											: "No other computers found on this network. Make sure Pine is open and visible on the other computer."}
									</p>
								)}
							</div>

							<Field>
								<FieldLabel htmlFor={`${field}-link`}>Or paste an invite link</FieldLabel>
								<InputGroup>
									<InputGroupInput
										id={`${field}-link`}
										placeholder="https://…/#peer=…"
										className="font-mono text-xs"
										value={link}
										onChange={(e) => setLink(e.target.value)}
										onKeyDown={(e) => e.key === "Enter" && link.trim() && !busy && void joinInvite()}
									/>
									<InputGroupAddon align="inline-end">
										<InputGroupButton
											variant="outline"
											disabled={busy || !link.trim()}
											onClick={() => void joinInvite()}
										>
											Connect
										</InputGroupButton>
									</InputGroupAddon>
								</InputGroup>
							</Field>

							<label className="flex items-start gap-2.5 text-sm">
								<Checkbox
									checked={myComputer}
									onCheckedChange={(v) => setMyComputer(v === true)}
									className="mt-0.5"
								/>
								<span className="flex flex-col gap-0.5">
									<span className="font-medium leading-tight">This is my computer</span>
									<span className="text-xs text-muted-foreground">
										Allow switching to it and sharing all agents. Leave unchecked for someone else.
									</span>
								</span>
							</label>

							{showSsh ? (
								<Field>
									<FieldLabel htmlFor={`${field}-ssh`}>Connect over SSH</FieldLabel>
									<InputGroup>
										<InputGroupInput
											id={`${field}-ssh`}
											placeholder="user@mac-studio.local"
											className="font-mono text-xs"
											value={sshHost}
											onChange={(e) => setSshHost(e.target.value)}
											onKeyDown={(e) => e.key === "Enter" && sshHost.trim() && !busy && void connectSsh()}
										/>
										<InputGroupAddon align="inline-end">
											<InputGroupButton
												variant="outline"
												disabled={busy || !sshHost.trim()}
												onClick={() => void connectSsh()}
											>
												{busy ? <Spinner /> : "Connect"}
											</InputGroupButton>
										</InputGroupAddon>
									</InputGroup>
									<FieldDescription>
										Saves this host for switching and pairs its agents automatically over SSH.
									</FieldDescription>
								</Field>
							) : (
								<div>
									<Button
										variant="link"
										size="xs"
										className="h-auto px-0 text-muted-foreground"
										onClick={() => setShowSsh(true)}
									>
										<TerminalIcon data-icon="inline-start" />
										Or connect a server over SSH
									</Button>
								</div>
							)}
						</DialogFields>
						<DialogFooter>
							<Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
						</DialogFooter>
					</TabsContent>

					{hasAccess ? (
						<TabsContent value="phone">
							<DialogFields>
								{error ? <FieldError>{error}</FieldError> : null}
								<div className="flex flex-col items-center gap-3 py-4 text-center">
									<span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
										<SmartphoneIcon className="size-5" />
									</span>
									<div className="flex flex-col gap-1">
										<p className="font-medium">Use Pine from your phone or browser</p>
										<p className="text-xs text-muted-foreground">
											{accessOn
												? "Show a QR code and pairing link to connect a phone or browser directly to this computer."
												: "Turns on phone & browser access for this computer and shows a QR code to scan."}
										</p>
									</div>
								</div>
							</DialogFields>
							<DialogFooter>
								<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
								<Button disabled={busy} onClick={() => void startPhonePairing()}>
									{accessOn ? "Show QR code" : "Turn on & show QR code"}
								</Button>
							</DialogFooter>
						</TabsContent>
					) : null}

					<TabsContent value="invite">
						{created ? (
							<>
								<div className="flex flex-col items-center gap-4 py-3">
									<QrCode value={created.link} label="Invite QR code" className="w-full max-w-52 rounded-lg" />
									<InputGroup>
										<InputGroupInput readOnly value={created.link} aria-label="Invite link" className="font-mono text-xs" />
										<InputGroupAddon align="inline-end">
											<InputGroupButton size="icon-xs" aria-label="Copy invite link" onClick={() => void copyInvite()}>
												<CopyIcon />
											</InputGroupButton>
										</InputGroupAddon>
									</InputGroup>
									<p className="text-xs text-muted-foreground">
										Single-use · expires in <span className="font-mono tabular-nums">{ttlLeft(created.expiresAt, now)}</span>
									</p>
								</div>
								<DialogFooter>
									<Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button>
									<Button onClick={() => void copyInvite()}>
										<CopyIcon data-icon="inline-start" />
										Copy link
									</Button>
								</DialogFooter>
							</>
						) : (
							<>
								<DialogFields>
									{error ? <FieldError>{error}</FieldError> : null}
									<Field>
										<FieldLabel htmlFor={`${field}-inv-name`}>Name</FieldLabel>
										<Input
											id={`${field}-inv-name`}
											placeholder="mac-studio, alice…"
											value={inviteName}
											onChange={(e) => setInviteName(e.target.value)}
										/>
									</Field>
									<FieldSet>
										<FieldLegend variant="label">Who is this for?</FieldLegend>
										<div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
											<button
												type="button"
												aria-pressed={inviteTrust === "owner"}
												onClick={() => setInviteTrust("owner")}
												className={`flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-colors ${
													inviteTrust === "owner" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
												}`}
											>
												<span className="font-medium">My computer</span>
												<span className="text-xs text-muted-foreground">Full trust · switch &amp; all agents</span>
											</button>
											<button
												type="button"
												aria-pressed={inviteTrust === "untrusted"}
												onClick={() => setInviteTrust("untrusted")}
												className={`flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-colors ${
													inviteTrust === "untrusted" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
												}`}
											>
												<span className="font-medium">Someone else</span>
												<span className="text-xs text-muted-foreground">Sandboxed · asks first</span>
											</button>
										</div>
									</FieldSet>
								</DialogFields>
								<DialogFooter>
									<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
									<Button disabled={busy || !inviteName.trim()} onClick={() => void generateInvite()}>
										Generate invite
									</Button>
								</DialogFooter>
							</>
						)}
					</TabsContent>
				</Tabs>
			</DialogContent>
		</Dialog>
	);
}
