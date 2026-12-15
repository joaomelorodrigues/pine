// Settings > Pair: minimalist single-screen home for pairing other devices (computers, phones, browsers).
// Single source of truth: switching computers lives in the sidebar footer & Cmd+K; chatting with remote agents
// lives in the sidebar agent picker. This page manages pairing and connection permissions only.
import {
	ChevronDownIcon,
	ChevronRightIcon,
	FolderOpenIcon,
	LaptopIcon,
	PlusIcon,
	RefreshCwIcon,
	SmartphoneIcon,
	TriangleAlertIcon,
	WifiIcon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { cn } from "cn";
import { api, type NearbyPeer, type PeerSummary, type PeerTrust } from "./api.ts";
import { bridge } from "./bridge.ts";
import type { AccessChange } from "./bridge.ts";
import {
	ACCESS_STATUS,
	AccessAdvancedFields,
	AccessTurnOnDialog,
	BrowserAccessFailed,
	deviceLine,
	useBrowserAccess,
} from "./BrowserAccess.tsx";
import { computerWord, isLocalHome, isPaired, isPeerHost, localHomeOf, OFFICIAL_SERVICE, peerHostOf } from "./machines.ts";
import { store, useModel } from "./model.ts";
import { PairDialog, peerAliasFromHost, PeerDetailView, PendingInvitesList } from "./Peers.tsx";
import { Disclosure, Failed, FLUSH_LIST, Page, Section, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText, tilde } from "./text.ts";

/** Session-scoped set of SSH hosts we already tried auto-pairing (or that the owner explicitly unpaired). */
const autoTriedSsh = new Set<string>();

function DeviceIcon({ icon, online }: { icon: ReactNode; online?: boolean }) {
	return (
		<span className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4">
			{icon}
			{online !== undefined ? (
				<span
					aria-label={online ? "Online" : "Offline"}
					className={cn(
						"absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card",
						online ? "bg-add" : "bg-muted-foreground/40",
					)}
				/>
			) : null}
		</span>
	);
}

function isSshHost(h: string | undefined): h is string {
	return Boolean(h && !isLocalHome(h) && !isPaired(h) && !isPeerHost(h) && !h.startsWith("wsl:"));
}

function peerSubtitle(p: PeerSummary): string {
	const parts: string[] = [];
	parts.push(p.online ? "Online" : "Offline");
	parts.push(p.trust === "owner" ? "Full control" : "Ask first");
	if (p.remoteAgents.length > 0) {
		parts.push(`${p.remoteAgents.length} agent${p.remoteAgents.length === 1 ? "" : "s"}`);
	}
	return parts.join(" · ");
}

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
	const [pairOpen, setPairOpen] = useState(false);
	const [turningOnAccess, setTurningOnAccess] = useState(false);
	const [error, setError] = useState<string>();
	const [accessError, setAccessError] = useState<string>();
	const [serviceUrl, setServiceUrl] = useState(status?.service ?? accessState?.service ?? OFFICIAL_SERVICE);
	const [savingService, setSavingService] = useState(false);
	const [scanning, setScanning] = useState(false);
	const [pairingId, setPairingId] = useState<string>();
	const [pairingSsh, setPairingSsh] = useState<string>();
	const [polledNearby, setPolledNearby] = useState<NearbyPeer[]>([]);
	const [localFolder, setLocalFolder] = useState("");
	const [localFolderError, setLocalFolderError] = useState<string>();
	const [distros, setDistros] = useState<string[]>([]);
	const field = useId();

	const scanNearby = useCallback(async (quiet = false) => {
		setScanning(true);
		if (!quiet) setError(undefined);
		try {
			const [res] = await Promise.all([api.peersNearby(), s.refreshPeers()]);
			setPolledNearby(res.peers);
			const offline = (store.peersStatus?.peers ?? []).filter((p) => !p.online);
			if (offline.length) {
				await Promise.allSettled(offline.map((p) => api.peersRefresh(p.name)));
				await s.refreshPeers();
			}
		} catch (e) {
			if (!quiet) setError(errText(e));
		} finally {
			setScanning(false);
		}
	}, [s]);

	useEffect(() => {
		if (!s.local) return;
		void s.refreshPeers();
		void scanNearby(true);
		Promise.resolve(bridge.wslDistros?.())
			.then((d) => setDistros(Array.isArray(d) ? d.filter((x): x is string => typeof x === "string") : []))
			.catch(() => setDistros([]));
	}, [s, s.local, scanNearby]);

	useEffect(() => {
		const next = status?.service ?? accessState?.service;
		if (next) setServiceUrl(next);
	}, [status?.service, accessState?.service]);

	useEffect(() => {
		if (s.settingsFind) setSelected(undefined);
	}, [s.settingsFind]);

	// Quietly auto-pair existing SSH hosts as owner peers once per session so switching & agents work together.
	const sshHosts = useMemo(() => s.prefs.hosts.filter(isSshHost), [s.prefs.hosts]);
	useEffect(() => {
		if (!s.local || !status || !status.enabled) return;
		const unpaired = sshHosts.filter(
			(h) => !autoTriedSsh.has(h) && !status.peers.some((p) => p.transport === "ssh" && p.sshHost === h),
		);
		if (!unpaired.length) return;
		let cancelled = false;
		void (async () => {
			for (const h of unpaired) {
				if (cancelled) return;
				autoTriedSsh.add(h);
				try {
					const existing = (store.peersStatus?.peers ?? []).map((p) => p.name);
					const alias = peerAliasFromHost(h, store.nameOf(h), existing);
					await api.peersAdd({ name: alias, sshHost: h, trust: "owner", agents: ["*"] });
					if (!cancelled) await store.refreshPeers();
				} catch {
					// Remote host offline or running older Pine — leave switchable via SSH with manual retry option.
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [s.local, status, sshHosts]);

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

	const switchHostForPeer = (p: PeerSummary): string => {
		if (p.sshHost && s.prefs.hosts.includes(p.sshHost)) return p.sshHost;
		return peerHostOf(p.name);
	};

	const activePeer = selected ? status?.peers.find((p) => p.name === selected) : undefined;
	if (activePeer) {
		const targetHost = switchHostForPeer(activePeer);
		const isActive = s.service.host === targetHost || (Boolean(activePeer.sshHost) && s.service.host === activePeer.sshHost);
		return (
			<PeerDetailView
				peer={activePeer}
				localAgents={s.agents.map((a) => a.id)}
				backLabel="Pair"
				computer={computer}
				switchHost={targetHost}
				isActive={isActive}
				onBack={() => setSelected(undefined)}
				onForgetHost={async (host) => {
					autoTriedSsh.add(host);
					await s.forgetMachine(host);
				}}
				onChanged={(nextName) => {
					if (nextName !== undefined) setSelected(nextName);
					void s.refreshPeers();
				}}
				onRemoved={() => {
					if (activePeer.sshHost) autoTriedSsh.add(activePeer.sshHost);
					setSelected(undefined);
					void s.refreshPeers();
				}}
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
		access.actions.set(what).then(
			() => setAccessError(undefined),
			(e: unknown) => setAccessError(errText(e)),
		);

	const turnAccess = (on: boolean) => {
		if (!accessState) return;
		const first = accessState.devices.length === 0 && !accessState.openAtLogin;
		if (on && first) setTurningOnAccess(true);
		else void changeAccess({ enabled: on });
	};

	const setVisibleOnNetwork = async (visible: boolean) => {
		await Promise.all([
			setPeerSetting({ visible }),
			accessState ? changeAccess({ visible }) : Promise.resolve(),
		]);
	};

	const saveUnifiedService = async () => {
		setSavingService(true);
		setError(undefined);
		setAccessError(undefined);
		try {
			await setPeerSetting({ service: serviceUrl });
			if (accessState && serviceUrl.trim() !== accessState.service) {
				await changeAccess({ service: serviceUrl.trim() });
			}
			toast.add({ title: "Signaling service saved" });
		} finally {
			setSavingService(false);
		}
	};

	const pairNearby = async (n: NearbyPeer, trust: PeerTrust = "owner") => {
		setPairingId(n.peerId);
		setError(undefined);
		try {
			const res = await api.peersPairNearby({
				peerId: n.peerId,
				service: n.service,
				nonce: n.nonce,
				trust,
				...(trust === "owner" ? { agents: ["*"] } : {}),
			});
			toast.add({ title: `Paired ${res.peer.name}` });
			await s.refreshPeers();
			setPolledNearby((prev) => prev.filter((x) => x.peerId !== n.peerId));
		} catch (e) {
			const msg = errText(e);
			if (msg !== "pairing cancelled") setError(msg);
		} finally {
			setPairingId(undefined);
		}
	};

	const addSshAndPair = async (rawHost: string) => {
		const trimmed = rawHost.trim();
		if (!trimmed) return;
		const before = new Set(s.prefs.hosts);
		const nextPrefs = await bridge.addHost(trimmed);
		s.prefs = nextPrefs;
		s.touch();
		const addedHost = nextPrefs.hosts.find((h) => !before.has(h)) ?? trimmed;
		autoTriedSsh.add(addedHost);
		const existing = (store.peersStatus?.peers ?? []).map((p) => p.name);
		const alias = peerAliasFromHost(addedHost, store.nameOf(addedHost), existing);
		try {
			const res = await api.peersAdd({ name: alias, sshHost: addedHost, trust: "owner", agents: ["*"] });
			await s.refreshPeers();
			toast.add({ title: `Paired ${res.peer.name}` });
		} catch {
			toast.add({
				title: `Added ${addedHost}`,
				description: "Switch to it from the sidebar. Update Pine on that computer to also use its agents.",
			});
		}
	};

	const pairExistingSsh = async (h: string) => {
		setPairingSsh(h);
		setError(undefined);
		try {
			const existing = (s.peersStatus?.peers ?? []).map((p) => p.name);
			const alias = peerAliasFromHost(h, s.nameOf(h), existing);
			const res = await api.peersAdd({ name: alias, sshHost: h, trust: "owner", agents: ["*"] });
			await s.refreshPeers();
			toast.add({ title: `Paired ${res.peer.name}`, description: "Its agents are now available in Pine." });
		} catch (e) {
			setError(errText(e));
		} finally {
			setPairingSsh(undefined);
		}
	};

	const addLocalHome = async () => {
		const dir = localFolder.trim();
		if (!dir) return;
		setLocalFolderError(undefined);
		try {
			s.prefs = await bridge.addHost(`local:${dir}`);
			setLocalFolder("");
			s.touch();
			toast.add({ title: "Local home added" });
		} catch (e) {
			setLocalFolderError(errText(e));
		}
	};

	const pairPhoneDirect = async () => {
		if (!accessState) return;
		if (accessState.status === "off") {
			await changeAccess({ enabled: true });
		}
		access.actions.add();
	};

	const pairedIds = new Set((status?.peers ?? []).map((p) => p.peerId));
	const nearbySource = Array.isArray(status?.nearby) ? status.nearby : polledNearby;
	const nearby = nearbySource.filter((n) => !pairedIds.has(n.peerId));

	const peers = status?.peers ?? [];
	const unpairedSshHosts = sshHosts.filter((h) => !peers.some((p) => p.transport === "ssh" && p.sshHost === h));
	const savedLocalHosts = s.prefs.hosts.filter((h) => isLocalHome(h) || h.startsWith("wsl:"));
	const unaddedDistros = distros.filter((d) => !s.prefs.hosts.includes(`wsl:${d}`));
	const pairedDevices = hasAccess ? (accessState?.devices ?? []) : [];

	const visibleChecked = Boolean(status?.visible ?? true);
	const serviceChanged =
		serviceUrl.trim() !== (status?.service ?? OFFICIAL_SERVICE) ||
		Boolean(accessState && serviceUrl.trim() !== accessState.service);

	const find = s.settingsFind?.find;
	const advancedOpen = Boolean(
		find &&
			(find.includes("access") ||
				find.includes("peers-service") ||
				find.includes("machine-needs") ||
				find.includes("add-machine")),
	);

	// Flatten all device rows into one unified Devices list so separators stay exact with zero gaps.
	const deviceRows: Array<{ key: string; node: ReactNode }> = [];

	for (const p of peers) {
		const switchHost = switchHostForPeer(p);
		const isActive = s.service.host === switchHost || (Boolean(p.sshHost) && s.service.host === p.sshHost);
		deviceRows.push({
			key: `peer:${p.name}`,
			node: (
				<SettingsItem
					variant="default"
					render={<button type="button" />}
					data-peer={p.name}
					data-environment={p.sshHost ?? switchHost}
					onClick={() => setSelected(p.name)}
					media={<DeviceIcon icon={<LaptopIcon />} online={p.online} />}
					title={
						<>
							<span className="min-w-0 wrap-anywhere">{p.name}</span>
							{isActive ? <Badge variant="secondary">Active</Badge> : null}
						</>
					}
					description={peerSubtitle(p)}
					actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
				/>
			),
		});
	}

	for (const h of unpairedSshHosts) {
		const isActive = s.service.host === h;
		const busyPair = pairingSsh === h;
		deviceRows.push({
			key: `ssh:${h}`,
			node: (
				<SettingsItem
					variant="default"
					data-environment={h}
					media={<DeviceIcon icon={<LaptopIcon />} />}
					title={
						<>
							<span className="min-w-0 wrap-anywhere">{s.nameOf(h)}</span>
							{isActive ? <Badge variant="secondary">Active</Badge> : null}
						</>
					}
					description="SSH · Agents not paired yet"
					actions={
						<div className="flex items-center gap-1.5">
							<Button
								variant="outline"
								size="sm"
								disabled={busyPair}
								onClick={() => void pairExistingSsh(h)}
							>
								{busyPair ? <Spinner data-icon="inline-start" /> : null}
								Pair agents
							</Button>
							<ConfirmButton
								label="Forget"
								action="forget"
								title={`Forget ${s.nameOf(h)}?`}
								description="Removes this computer from your list."
								confirmLabel="Forget"
								onConfirm={() => {
									autoTriedSsh.add(h);
									void s.forgetMachine(h);
								}}
							/>
						</div>
					}
				/>
			),
		});
	}

	for (const d of pairedDevices) {
		deviceRows.push({
			key: `device:${d.id}`,
			node: (
				<SettingsItem
					variant="default"
					data-device={d.id}
					media={<DeviceIcon icon={<SmartphoneIcon />} online={Boolean(d.connected)} />}
					title={<span className="min-w-0 wrap-anywhere">{d.name}</span>}
					description={deviceLine(d, access.now)}
					actions={
						<ConfirmButton
							label="Remove"
							action="remove"
							title={`Remove ${d.name}?`}
							description="It will no longer be able to connect to this computer until paired again."
							confirmLabel="Remove"
							onConfirm={() => void access.actions.remove(d.id)}
						/>
					}
				/>
			),
		});
	}

	for (const h of savedLocalHosts) {
		const isActive = s.service.host === h;
		const dir = localHomeOf(h);
		deviceRows.push({
			key: `local:${h}`,
			node: (
				<SettingsItem
					variant="default"
					data-environment={h}
					media={<DeviceIcon icon={<FolderOpenIcon />} />}
					title={
						<>
							<span className="min-w-0 wrap-anywhere">{s.nameOf(h)}</span>
							{isActive ? <Badge variant="secondary">Active</Badge> : null}
						</>
					}
					description={dir ? tilde(dir) : h}
					actions={
						<ConfirmButton
							label="Forget"
							action="forget"
							title={`Forget ${s.nameOf(h)}?`}
							description="Removes this local home from your list."
							confirmLabel="Forget"
							onConfirm={() => void s.forgetMachine(h)}
						/>
					}
				/>
			),
		});
	}

	for (const d of unaddedDistros) {
		deviceRows.push({
			key: `wsl:${d}`,
			node: (
				<SettingsItem
					variant="default"
					media={<DeviceIcon icon={<LaptopIcon />} />}
					title={d}
					description="WSL on this computer"
					actions={
						<Button
							variant="outline"
							size="sm"
							onClick={() => void bridge.addHost(`wsl:${d}`).then((p) => { s.prefs = p; s.touch(); })}
						>
							Add
						</Button>
					}
				/>
			),
		});
	}

	for (const n of nearby) {
		deviceRows.push({
			key: `nearby:${n.peerId}`,
			node: (
				<SettingsItem
					variant="default"
					data-nearby={n.peerId}
					media={<DeviceIcon icon={<WifiIcon />} />}
					title={`Pine ${n.shortId}`}
					description={n.host ? `${n.host} · Nearby on this network` : "Nearby on this network"}
					actions={
						<Button
							variant="outline"
							size="sm"
							disabled={pairingId === n.peerId}
							onClick={() => void pairNearby(n, "owner")}
						>
							{pairingId === n.peerId ? <Spinner data-icon="inline-start" /> : null}
							Pair
						</Button>
					}
				/>
			),
		});
	}

	const pairAction = hasAccess ? (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" data-action="pair" />}>
				<PlusIcon data-icon="inline-start" />
				Pair
				<ChevronDownIcon data-icon="inline-end" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-52">
				<DropdownMenuGroup>
					<DropdownMenuItem onClick={() => void pairPhoneDirect()}>
						<SmartphoneIcon />
						Phone or browser
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setPairOpen(true)}>
						<LaptopIcon />
						Computer (link or SSH)
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	) : (
		<Button variant="outline" data-action="pair" onClick={() => setPairOpen(true)}>
			<PlusIcon data-icon="inline-start" />
			Pair
		</Button>
	);

	return (
		<Page
			title="Pair"
			lead="Connect other devices, or invite someone else. Switch computers from the bottom of the sidebar."
			actions={pairAction}
		>
			{error ? <Failed error={error} /> : null}
			{accessError ? <Failed error={accessError} /> : null}
			{hasAccess && access.loadError ? <BrowserAccessFailed error={access.loadError} /> : null}

			{accessState?.problem ? (
				<Alert variant="destructive" data-slot="access-error">
					<TriangleAlertIcon />
					<AlertTitle>Phones &amp; browsers could not connect</AlertTitle>
					<AlertDescription>{accessState.problem.message}</AlertDescription>
				</Alert>
			) : null}

			<Section
				title="Devices"
				data-find="peers-list"
				flush={deviceRows.length > 0}
				actions={
					<Button
						variant="ghost"
						size="sm"
						disabled={scanning}
						aria-label="Scan nearby devices"
						onClick={() => void scanNearby(false)}
					>
						<RefreshCwIcon data-icon="inline-start" className={scanning ? "animate-spin" : undefined} />
						{scanning ? "Scanning…" : "Scan"}
					</Button>
				}
			>
				{deviceRows.length > 0 ? (
					<ItemGroup className={FLUSH_LIST}>
						{deviceRows.map((row, idx) => (
							<Fragment key={row.key}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								{row.node}
							</Fragment>
						))}
					</ItemGroup>
				) : (
					<Empty className="border-0 py-6">
						<EmptyHeader>
							<EmptyMedia variant="icon"><LaptopIcon /></EmptyMedia>
							<EmptyTitle>No paired devices yet</EmptyTitle>
							<EmptyDescription>
								Pair a phone, browser, or another computer. Nearby Pines on the same Wi-Fi appear here automatically.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				)}
			</Section>

			{status?.invites.length ? (
				<PendingInvitesList
					invites={status.invites}
					onRevoke={async (id) => {
						await api.peersRevokeInvite(id);
						await s.refreshPeers();
					}}
				/>
			) : null}

			<Section data-setting="peers-this">
				<Field orientation="horizontal">
					<FieldContent className="min-w-0">
						<FieldLabel htmlFor={`${field}-visible`}>Visible on this network</FieldLabel>
						<FieldDescription>
							Let your other devices find this {computer} on the same Wi-Fi without a link.
							{status && visibleChecked ? <> Shown to other devices as <span className="font-mono text-xs">Pine {status.shortId}</span>.</> : null}
						</FieldDescription>
					</FieldContent>
					<Switch
						id={`${field}-visible`}
						checked={visibleChecked}
						onCheckedChange={(v) => void setVisibleOnNetwork(v)}
					/>
				</Field>
			</Section>

			<Disclosure
				title="Advanced"
				about="Startup, connection switches, signaling service, TURN relay, local folders, and SSH requirements."
				badge={
					accessState?.testServices ? (
						<Badge variant="destructive" className="h-4">test services on</Badge>
					) : accessState?.relay?.address ? (
						<Badge variant="secondary" className="h-4">relay set</Badge>
					) : undefined
				}
				openWhen={advancedOpen}
			>
				<SettingsRows>
					{accessState ? (
						<Field orientation="horizontal">
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-login`}>Open Pine at login</FieldLabel>
								<FieldDescription>
									Start Pine automatically when you sign in so this {computer} stays reachable.
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${field}-login`}
								data-slot="access-login"
								checked={accessState.openAtLogin}
								onCheckedChange={(openAtLogin) => void changeAccess({ openAtLogin })}
							/>
						</Field>
					) : null}

					<Field orientation="horizontal">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-p2p-enabled`}>Computer-to-computer (P2P)</FieldLabel>
							<FieldDescription>
								Allow paired computers to connect directly to this {computer}.
							</FieldDescription>
						</FieldContent>
						<Switch
							id={`${field}-p2p-enabled`}
							checked={status?.enabled ?? true}
							onCheckedChange={(enabled) => void setPeerSetting({ enabled })}
						/>
					</Field>

					{accessState ? (
						<Field orientation="horizontal" data-setting="access">
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-access-enabled`} className="flex items-center gap-2">
									<span>Phones &amp; browsers</span>
									<Badge variant={ACCESS_STATUS[accessState.status].variant} data-slot="access-status">
										{ACCESS_STATUS[accessState.status].text}
									</Badge>
								</FieldLabel>
								<FieldDescription>
									Keep this {computer} reachable from paired phones and browsers while Pine is open.
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${field}-access-enabled`}
								data-slot="access-enabled"
								checked={accessState.status !== "off"}
								onCheckedChange={turnAccess}
							/>
						</Field>
					) : null}

					<Field data-setting="peers-service">
						<FieldLabel htmlFor={`${field}-service`}>Signaling service</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id={`${field}-service`}
								className="font-mono"
								value={serviceUrl}
								onChange={(e) => setServiceUrl(e.target.value)}
								onKeyDown={(e) => e.key === "Enter" && serviceChanged && void saveUnifiedService()}
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									variant="outline"
									disabled={savingService || !serviceChanged}
									onClick={() => void saveUnifiedService()}
								>
									Save
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<FieldDescription>
							WebRTC meeting service used to establish direct connections with other computers, phones, and browsers.
						</FieldDescription>
					</Field>

					{accessState ? (
						<AccessAdvancedFields
							state={accessState}
							computer={computer}
							actions={access.actions}
							onError={setAccessError}
							hideService
						/>
					) : null}

					<Field data-find="add-machine" data-invalid={localFolderError ? true : undefined}>
						<FieldLabel htmlFor={`${field}-local-home`}>Local Pine home folder</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id={`${field}-local-home`}
								className="font-mono"
								placeholder="~/.pine-work"
								value={localFolder}
								onChange={(e) => {
									setLocalFolder(e.target.value);
									setLocalFolderError(undefined);
								}}
								onKeyDown={(e) => e.key === "Enter" && localFolder.trim() && void addLocalHome()}
							/>
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									variant="outline"
									disabled={!localFolder.trim()}
									onClick={() => void addLocalHome()}
								>
									Add
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>
						<FieldDescription>
							Switch to a separate Pine home folder on this {computer}.
						</FieldDescription>
						{localFolderError ? <FieldError>{localFolderError}</FieldError> : null}
					</Field>

					<Field data-find="machine-needs">
						<FieldLabel>SSH requirements</FieldLabel>
						{machineNeeds}
					</Field>
				</SettingsRows>
			</Disclosure>

			<PairDialog
				open={pairOpen}
				onOpenChange={setPairOpen}
				computer={computer}
				localAgents={s.agents.map((a) => a.id)}
				onAddSsh={addSshAndPair}
				onPaired={() => void s.refreshPeers()}
			/>

			{accessState ? (
				<AccessTurnOnDialog
					open={turningOnAccess}
					onOpenChange={setTurningOnAccess}
					computer={computer}
					onConfirm={(openAtLogin) => {
						setTurningOnAccess(false);
						void changeAccess({ enabled: true, openAtLogin });
					}}
				/>
			) : null}
		</Page>
	);
}
