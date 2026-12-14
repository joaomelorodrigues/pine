// Settings > Pair: single home for connecting this Pine with other Pines (P2P / LAN / SSH),
// paired phones & browsers (Browser access), and switching to another machine's Pine (Environments).
import {
	ChevronRightIcon,
	Link2Icon,
	PlusIcon,
	RefreshCwIcon,
	Share2Icon,
	TriangleAlertIcon,
	WifiIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { api, type NearbyPeer } from "./api.ts";
import {
	ACCESS_STATUS,
	AccessAdvancedFields,
	AccessDevicesSection,
	AccessTurnOnDialog,
	BrowserAccessFailed,
	useBrowserAccess,
} from "./BrowserAccess.tsx";
import type { AccessChange } from "./bridge.ts";
import { computerWord, OFFICIAL_SERVICE } from "./machines.ts";
import { store, useModel } from "./model.ts";
import { AddPeerDialog, InvitePeerDialog, PeerDetailView, PendingInvitesList } from "./Peers.tsx";
import { Disclosure, FLUSH_LIST, Page, Section, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText } from "./text.ts";

export function PairPage({
	hasAccess,
	machines,
	machineNeeds,
}: {
	hasAccess: boolean;
	machines: ReactNode;
	machineNeeds: ReactNode;
}) {
	const s = useModel(store);
	const computer = computerWord(s.platform);
	const status = s.peersStatus;
	const access = useBrowserAccess(hasAccess);
	const accessState = access.state;

	const [selected, setSelected] = useState<string>();
	const [inviteOpen, setInviteOpen] = useState(false);
	const [addOpen, setAddOpen] = useState(false);
	const [turningOnAccess, setTurningOnAccess] = useState(false);
	const [error, setError] = useState<string>();
	const [accessError, setAccessError] = useState<string>();
	const [peerService, setPeerService] = useState(status?.service ?? OFFICIAL_SERVICE);
	const [savingService, setSavingService] = useState(false);
	const [scanning, setScanning] = useState(false);
	const [pairingId, setPairingId] = useState<string>();
	const [polledNearby, setPolledNearby] = useState<NearbyPeer[]>([]);
	const field = useId();

	useEffect(() => {
		if (s.local) void s.refreshPeers();
	}, [s, s.local]);

	useEffect(() => {
		if (status?.service) setPeerService(status.service);
	}, [status?.service]);

	// Mobile & web clients have no local daemon: keep the single Pair page focused on pairing/switching machines.
	if (!s.local) {
		const pairing = s.machinesShown.view === "pair";
		const find = s.settingsFind?.find;
		return (
			<Page
				title="Pair"
				back={s.machinesShown.back ? { label: "Back to pairing", onClick: () => s.showMachines("pair") } : undefined}
				lead={
					pairing
						? `This ${s.device} connects to Pine running on a paired computer. Switch between paired computers at the bottom of the sidebar.`
						: "Connect this app to Pine running on another computer over SSH. Switch between machines at the bottom of the sidebar."
				}
			>
				{machines}
				{!pairing ? (
					<Disclosure
						title="Machine requirements"
						about="What needs to be set up on a remote computer before you connect over SSH."
						data-find="machine-needs"
						openWhen={Boolean(find && find.includes("machine-needs"))}
					>
						{machineNeeds}
					</Disclosure>
				) : null}
			</Page>
		);
	}

	const activePeer = selected ? status?.peers.find((p) => p.name === selected) : undefined;
	if (activePeer) {
		return (
			<PeerDetailView
				peer={activePeer}
				localAgents={s.agents.map((a) => a.id)}
				backLabel="Pair"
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

	const changeAccess = (what: AccessChange) =>
		void access.actions.set(what).then(
			() => setAccessError(undefined),
			(e: unknown) => setAccessError(errText(e)),
		);

	const turnAccess = (on: boolean) => {
		if (!accessState) return;
		const first = accessState.devices.length === 0 && !accessState.openAtLogin;
		if (on && first) setTurningOnAccess(true);
		else changeAccess({ enabled: on });
	};

	const savePeerService = async () => {
		setSavingService(true);
		try {
			await setPeerSetting({ service: peerService });
			toast.add({ title: "Signaling service saved" });
		} finally {
			setSavingService(false);
		}
	};

	const scanNearby = async () => {
		setScanning(true);
		try {
			const res = await api.peersNearby();
			setPolledNearby(res.peers);
			await s.refreshPeers();
		} catch {
			// Ignore scan errors when offline
		} finally {
			setScanning(false);
		}
	};

	const pairNearby = async (n: NearbyPeer) => {
		setPairingId(n.peerId);
		setError(undefined);
		try {
			const res = await api.peersPairNearby({ peerId: n.peerId, service: n.service, nonce: n.nonce });
			setPolledNearby((prev) => prev.filter((p) => p.peerId !== n.peerId));
			await s.refreshPeers();
			toast.add({ title: `Paired Pine "${res.peer.name}"` });
		} catch (e) {
			setError(errText(e));
		} finally {
			setPairingId(undefined);
		}
	};

	const peersEnabled = Boolean(status?.enabled);
	const hostBadge = !peersEnabled
		? { label: "off", variant: "secondary" as const }
		: status?.hostOnline
			? { label: "online", variant: "default" as const }
			: { label: "connecting", variant: "outline" as const };
	const peersPausedUntil = status?.lanPausedUntil && status.lanPausedUntil > Date.now() ? status.lanPausedUntil : 0;
	const accessPausedMs = accessState?.paused ? Date.parse(accessState.paused) : 0;
	const accessPausedUntil = Number.isFinite(accessPausedMs) && accessPausedMs > Date.now() ? accessPausedMs : 0;
	const pausedUntil = Math.max(peersPausedUntil, accessPausedUntil);

	const canBeVisible = peersEnabled || Boolean(accessState?.enabled);
	const peersVisibleOn = peersEnabled && Boolean(status?.visible) && !peersPausedUntil;
	const accessVisibleOn = Boolean(accessState?.enabled && accessState.visible && !accessPausedUntil);
	const visibleChecked = peersVisibleOn || accessVisibleOn;

	const setVisible = (visible: boolean) => {
		if (peersEnabled) void setPeerSetting({ visible });
		if (hasAccess && accessState?.enabled) changeAccess({ visible });
	};

	const pairedIds = new Set((status?.peers ?? []).map((p) => p.peerId).filter(Boolean));
	const lanOutgoing = status?.lanOutgoing ?? s.peerLanOutgoing;
	const liveNearby = status?.nearby ?? [];
	const nearby = (liveNearby.length ? liveNearby : polledNearby).filter((n) => !pairedIds.has(n.peerId));
	const hasPeersOrNearby = Boolean(status?.peers.length || nearby.length);

	const accessStatus = accessState ? ACCESS_STATUS[accessState.status] : undefined;
	const find = s.settingsFind?.find;
	const openAdvanced = Boolean(
		accessState?.relay?.address ||
			accessState?.relay?.check ||
			accessState?.testServices ||
			accessState?.problem?.kind === "address" ||
			(find && ["machine-needs", "peers-service", "access-service", "access-relay", "access-test-services"].some((n) => find.includes(n))),
	);

	return (
		<Page
			title="Pair"
			lead={`Connect this ${computer} with other Pines, phones, and browsers.`}
			actions={
				<>
					<Button variant="outline" data-action="peers-invite" onClick={() => setInviteOpen(true)}>
						<Share2Icon data-icon="inline-start" />
						Invite
					</Button>
					<Button data-create="" data-action="peers-add" onClick={() => setAddOpen(true)}>
						<PlusIcon data-icon="inline-start" />
						Add Pine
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

			{accessState?.problem || accessError ? (
				<Alert variant="destructive" data-slot="access-problem">
					<TriangleAlertIcon />
					<AlertDescription>{accessError ?? accessState?.problem?.message}</AlertDescription>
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

			<Section title={`This ${computer}`} data-find="pair-this">
				<SettingsRows>
					<Field orientation="horizontal" data-setting="peers-this">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-peers-enabled`}>
								Other Pines (P2P)
								<Badge variant={hostBadge.variant} className="h-4">{hostBadge.label}</Badge>
							</FieldLabel>
							<FieldDescription>
								{status?.shortId ? `Identity ${status.shortId} · ` : ""}
								Connect directly with other Pine instances over encrypted peer-to-peer WebRTC. When off, only SSH peers you dial are used.
							</FieldDescription>
						</FieldContent>
						<Switch
							id={`${field}-peers-enabled`}
							data-slot="peers-enabled"
							checked={peersEnabled}
							onCheckedChange={(v) => void setPeerSetting({ enabled: v })}
						/>
					</Field>

					{hasAccess && accessState && accessStatus ? (
						<Field orientation="horizontal" data-setting="access">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-access-on`}>
									Phones &amp; browsers
									<Badge data-slot="access-status" data-state={accessState.status} variant={accessStatus.variant} className="h-4">
										{accessStatus.text}
									</Badge>
								</FieldLabel>
								<FieldDescription>
									{accessState.status === "unreachable"
										? `Pine can't reach the service that helps your paired devices find this ${computer}. It'll keep trying, and everything else works as usual.`
										: "Use your Pine chats from a paired phone or browser anywhere over a direct peer-to-peer connection."}
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${field}-access-on`}
								data-slot="access-switch"
								checked={accessState.enabled}
								disabled={accessState.problem?.kind === "keychain"}
								onCheckedChange={turnAccess}
							/>
						</Field>
					) : null}

					<Field orientation="horizontal" data-setting="access-visible" data-disabled={!canBeVisible ? true : undefined}>
						<FieldContent>
							<FieldLabel htmlFor={`${field}-visible`}>Visible on this network</FieldLabel>
							<FieldDescription>
								{pausedUntil
									? `Paused until ${new Date(pausedUntil).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} after 3 refused pairing requests. Turn back on to unpause now.`
									: `Lets other Pines and the Pine phone app on your local network spot this ${computer} and request to pair with a 4-digit code.`}
							</FieldDescription>
						</FieldContent>
						<Switch
							id={`${field}-visible`}
							data-slot="pair-visible"
							checked={visibleChecked}
							disabled={!canBeVisible}
							onCheckedChange={setVisible}
						/>
					</Field>

					{hasAccess && accessState ? (
						<Field orientation="horizontal" data-setting="access-login">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-login`}>Open Pine at login</FieldLabel>
								<FieldDescription>
									Starts Pine automatically when you sign in, so your paired devices and Pines can reach this {computer} after a restart.
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${field}-login`}
								data-slot="access-login"
								checked={accessState.openAtLogin}
								onCheckedChange={(openAtLogin) => changeAccess({ openAtLogin })}
							/>
						</Field>
					) : null}
				</SettingsRows>
			</Section>

			<Section
				title="Other Pines"
				about="Paired Pines expose their agents directly in your sidebar and agent picker."
				data-find="peers-list"
				flush={hasPeersOrNearby}
				actions={
					peersEnabled ? (
						<Button variant="outline" size="sm" data-action="peers-scan" disabled={scanning} onClick={() => void scanNearby()}>
							<RefreshCwIcon data-icon="inline-start" className={scanning ? "animate-spin" : undefined} />
							Scan nearby
						</Button>
					) : undefined
				}
			>
				{!hasPeersOrNearby ? (
					<Empty className="border-0 py-6">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<Link2Icon />
							</EmptyMedia>
							<EmptyTitle>No paired Pines yet</EmptyTitle>
							<EmptyDescription>
								Invite another Pine with a link, wait for a nearby Pine on your network, or pair an SSH machine below.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup className={FLUSH_LIST}>
						{(status?.peers ?? []).map((p, idx) => (
							<Fragment key={p.name}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									variant="default"
									render={<button type="button" />}
									onClick={() => setSelected(p.name)}
									data-peer-row={p.name}
									media={<Link2Icon />}
									mediaVariant="icon"
									title={
										<>
											{p.name}
											<Badge variant={p.online ? "default" : "secondary"}>{p.online ? "online" : "offline"}</Badge>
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

						{nearby.map((n, idx) => {
							const outgoing = lanOutgoing.find((o) => o.peerId === n.peerId);
							const isPairing = pairingId === n.peerId || Boolean(outgoing);
							return (
								<Fragment key={`nearby:${n.peerId}`}>
									{(status?.peers.length ?? 0) > 0 || idx > 0 ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										variant="default"
										data-nearby-peer={n.peerId}
										media={<WifiIcon />}
										mediaVariant="icon"
										title={
											<>
												<span>Pine {n.shortId}</span>
												<Badge variant="secondary">nearby</Badge>
											</>
										}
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
												"Spotted on this local network · confirm with a 4-digit code to pair."
											)
										}
										actions={
											<Button
												size="sm"
												variant="outline"
												data-action="pair-nearby"
												disabled={isPairing}
												onClick={() => void pairNearby(n)}
											>
												{isPairing ? <Spinner data-icon="inline-start" /> : null}
												{isPairing ? (outgoing?.code ? "Waiting…" : "Connecting…") : "Pair"}
											</Button>
										}
									/>
								</Fragment>
							);
						})}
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

			{hasAccess ? (
				accessState ? (
					<AccessDevicesSection title="Phones & browsers" state={accessState} now={access.now} actions={access.actions} />
				) : access.loadError ? (
					<BrowserAccessFailed error={access.loadError} />
				) : (
					<Section title="Phones & browsers" data-slot="access-skeleton">
						<div className="flex items-center gap-4 py-2">
							<Skeleton className="h-4 w-1/2" />
						</div>
					</Section>
				)
			) : null}

			{machines}

			<Disclosure
				title="Advanced"
				about="Signaling services, TURN relay for strict networks, preview test builds, and SSH requirements."
				badge={
					accessState?.testServices ? (
						<Badge variant="destructive" className="h-4">test services on</Badge>
					) : accessState?.relay?.address ? (
						<Badge variant="secondary" className="h-4">relay set</Badge>
					) : undefined
				}
				openWhen={openAdvanced}
			>
				<SettingsRows className="*:py-2.5">
					<Field data-setting="peers-service">
						<FieldLabel htmlFor={`${field}-peer-service`}>Peer signaling service</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id={`${field}-peer-service`}
								className="font-mono"
								placeholder={OFFICIAL_SERVICE}
								value={peerService}
								onChange={(e) => setPeerService(e.target.value)}
								onKeyDown={(e) => e.key === "Enter" && peerService.trim() !== (status?.service ?? "") && void savePeerService()}
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									variant="outline"
									disabled={savingService || peerService.trim() === (status?.service ?? "")}
									onClick={() => void savePeerService()}
								>
									Save
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<FieldDescription>
							Used only to exchange WebRTC handshakes between Pines; all peer traffic is end-to-end encrypted and mutually authenticated with Ed25519.
						</FieldDescription>
					</Field>

					{hasAccess && accessState ? (
						<AccessAdvancedFields state={accessState} computer={computer} actions={access.actions} onError={setAccessError} />
					) : null}

					<Field data-find="machine-needs">
						<FieldLabel>SSH machine requirements</FieldLabel>
						{machineNeeds}
					</Field>
				</SettingsRows>
			</Disclosure>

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
					toast.add({ title: `Paired Pine "${peer.name}"` });
				}}
			/>
			<AccessTurnOnDialog
				open={turningOnAccess}
				onOpenChange={setTurningOnAccess}
				computer={computer}
				onConfirm={(openAtLogin) => changeAccess({ enabled: true, openAtLogin })}
			/>
		</Page>
	);
}
