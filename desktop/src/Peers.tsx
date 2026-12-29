// Peer detail sheet, pending invites list, and pairing dialog used by Settings > Pair.
// Paired computers are always your own machines with full access, except one the owner lets use shared
// models and nothing else ("Models only").
import {
	CopyIcon,
	LaptopIcon,
	RefreshCwIcon,
	Trash2Icon,
} from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";
import { useInterval } from "usehooks-ts";
import { ConfirmButton, ConfirmDialog } from "@/components/confirm-dialog";
import { QrCode } from "@/components/qr-code";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { api, type PeerAccess, type PeerInvite, type PeerSummary, type Provider } from "./api.ts";
import { isPeerHost } from "./machines.ts";
import { providerName } from "./providers.ts";
import { CONTROL, Control, DialogFields, Failed, FLUSH_LIST, Page, Section, SettingsDialog as DialogContent, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText } from "./text.ts";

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
						title={inv.label ?? inv.name}
						description={
							<>
								Expires in <span className="font-mono tabular-nums">{ttlLeft(inv.expiresAt, now)}</span>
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

const RATES = [0, 50, 100, 200, 500];
const rateLabel = (n: number) => (n === 0 ? "No limit" : `${n} an hour`);

/** What of `list` is on for one provider: all its models, some of them (chosen with `pine peer update --models`), or none. */
export function sharedOf(list: readonly string[], provider: string): "all" | "some" | "none" {
	if (list.includes("*") || list.includes(`${provider}/*`)) return "all";
	return list.some((m) => m.startsWith(`${provider}/`)) ? "some" : "none";
}

/** The list after one provider's switch is moved. "*" becomes the providers it stood for once one of them is taken out. */
export function shareProvider(list: readonly string[], providers: readonly string[], provider: string, on: boolean): string[] {
	const now = list.includes("*") ? providers.map((p) => `${p}/*`) : list;
	const rest = now.filter((m) => !m.startsWith(`${provider}/`));
	return on ? [...rest, `${provider}/*`] : rest;
}

/** Which of this computer's models the peer may use, and how often. The sign-ins stay here. */

export function PeerModels({ peer, providers, busy, onChange }: {
	peer: PeerSummary;
	/** The providers signed in to on this computer; undefined while they load. */
	providers?: Provider[];
	busy?: boolean;
	onChange: (patch: { models?: string[]; modelRate?: number }) => void;
}) {
	const models = peer.models ?? [];
	const rate = peer.modelRate ?? 0;
	const field = useId();
	const ids = providers?.map((p) => p.id) ?? [];
	const rates = [...new Set([...RATES, rate])].sort((a, b) => a - b);
	const borrowed = peer.borrowed?.length ?? 0;
	const called = peer.label ?? peer.name;
	return (
		<Section
			title="Shared models"
			about={<>Let {called} use this computer&apos;s sign-ins. Its requests run here and count toward your usage, and the sign-in never leaves this computer.</>}
		>
			<SettingsRows>
				{providers === undefined ? (
					<Field orientation="horizontal"><Skeleton className="h-5 w-1/2" /></Field>
				) : providers.length === 0 ? (
					<Field><FieldDescription>Sign in to a provider in Models to share it.</FieldDescription></Field>
				) : providers.map((p) => {
					const shared = sharedOf(models, p.id);
					return (
						<Field key={p.id} orientation="horizontal">
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-${p.id}`}>{providerName(p)}</FieldLabel>
								<FieldDescription>
									{shared === "some" ? `${models.filter((m) => m.startsWith(`${p.id}/`)).length} of ${p.models} models` : `${p.models} model${p.models === 1 ? "" : "s"}`}
								</FieldDescription>
							</FieldContent>
							<Switch
								id={`${field}-${p.id}`}
								checked={shared !== "none"}
								disabled={busy}
								onCheckedChange={(on) => onChange({ models: shareProvider(models, ids, p.id, on) })}
							/>
						</Field>
					);
				})}
				{models.length ? (
					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-rate`}>Request limit</FieldLabel>
							<FieldDescription>{peer.modelUsage ?? 0} in the last hour. One answer can take several requests.</FieldDescription>
						</FieldContent>
						<Control>
							<Select value={String(rate)} onValueChange={(v) => v !== null && onChange({ modelRate: Number(v) })} disabled={busy}>
								<SelectTrigger id={`${field}-rate`} className={CONTROL}><SelectValue>{rateLabel(rate)}</SelectValue></SelectTrigger>
								<SelectContent>{rates.map((n) => <SelectItem key={n} value={String(n)}>{rateLabel(n)}</SelectItem>)}</SelectContent>
							</Select>
						</Control>
					</Field>
				) : null}
				{borrowed ? (
					<Field>
						<FieldContent>
							<FieldTitle>From {called}</FieldTitle>
							<FieldDescription>
								{borrowed} model{borrowed === 1 ? "" : "s"} you can use here. Pick one in the model menu under “Shared by {called}”. What you send it goes through {called}.
							</FieldDescription>
						</FieldContent>
					</Field>
				) : null}
			</SettingsRows>
		</Section>
	);
}

const ACCESS: Record<PeerAccess, string> = { full: "Full access", models: "Models only" };
const ACCESS_ABOUT: Record<PeerAccess, string> = {
	full: "It can use your agents, files and settings here. For your own computers.",
	models: "It can use the models you share with it, and nothing else here.",
};

function AccessSelect({ id, value, disabled, className, onChange }: { id: string; value: PeerAccess; disabled?: boolean; className?: string; onChange: (access: PeerAccess) => void }) {
	return (
		<Select value={value} onValueChange={(v) => v !== null && v !== value && onChange(v as PeerAccess)} disabled={disabled}>
			<SelectTrigger id={id} className={className ?? CONTROL}><SelectValue>{ACCESS[value]}</SelectValue></SelectTrigger>
			<SelectContent>{(["full", "models"] as const).map((a) => <SelectItem key={a} value={a}>{ACCESS[a]}</SelectItem>)}</SelectContent>
		</Select>
	);
}

export function PeerDetailView({
	peer,
	onBack,
	onChanged,
	onRemoved,
	backLabel = "Pair",
	switchHost,
	isActive = false,
	onForgetHost,
}: {
	peer: PeerSummary;
	localAgents?: string[];
	onBack: () => void;
	onChanged: (nextName?: string) => void;
	onRemoved: () => void;
	onOpenChat?: (agentId: string) => void;
	backLabel?: string;
	computer?: string;
	switchHost?: string;
	isActive?: boolean;
	onForgetHost?: (host: string) => Promise<void>;
}) {
	const called = peer.label ?? peer.name;
	const [alias, setAlias] = useState(called);
	const [widening, setWidening] = useState(false);
	const [saving, setSaving] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string>();
	const [providers, setProviders] = useState<Provider[]>();
	const [sharing, setSharing] = useState(false);
	const field = useId();

	useEffect(() => {
		let gone = false;
		api.providers().then(
			(list) => !gone && setProviders(list.filter((p) => p.signedIn && !p.hidden && p.models > 0)),
			(e) => !gone && (setProviders([]), setError(errText(e))),
		);
		return () => {
			gone = true;
		};
	}, []);

	const share = async (patch: { models?: string[]; modelRate?: number; access?: PeerAccess }) => {
		setSharing(true);
		setError(undefined);
		try {
			await api.peersUpdate({ name: peer.name, ...patch });
			onChanged();
		} catch (e) {
			setError(errText(e));
		} finally {
			setSharing(false);
		}
	};

	useEffect(() => {
		setAlias(called);
	}, [called]);

	const save = async () => {
		const nextName = alias.trim();
		if (!nextName || nextName === called) return;
		setSaving(true);
		setError(undefined);
		try {
			const res = await api.peersUpdate({ name: peer.name, rename: nextName });
			toast.add({ title: `Renamed to ${res.peer.label ?? res.peer.name}` });
			onChanged(res.peer.name);
		} catch (e) {
			setError(errText(e));
		} finally {
			setSaving(false);
		}
	};

	const refresh = async () => {
		const wasOffline = !peer.online;
		setRefreshing(true);
		setError(undefined);
		try {
			await api.peersRefresh(peer.name);
			onChanged();
			toast.add({ title: wasOffline ? `Connected to ${called}` : "Agents refreshed" });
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
		toast.add({ title: `Unpaired ${called}` });
		onRemoved();
	};

	const dirty = alias.trim().length > 0 && alias.trim() !== called;

	const transportLine =
		peer.transport === "ssh"
			? `SSH (${peer.sshHost ?? ""})`
			: "End-to-end encrypted";
	const agentLine =
		peer.remoteAgents.length > 0
			? ` · ${peer.remoteAgents.length} agent${peer.remoteAgents.length === 1 ? "" : "s"}`
			: "";

	return (
		<Page
			back={{ label: backLabel, onClick: onBack }}
			title={
				<span className="flex items-center gap-2.5">
					<span className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
						<LaptopIcon className="size-4" />
						<span
							aria-label={peer.online ? "Online" : "Offline"}
							className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background ${peer.online ? "bg-add" : "bg-muted-foreground/40"}`}
						/>
					</span>
					<span>{called}</span>
					{isActive ? <Badge variant="secondary">Active</Badge> : null}
				</span>
			}
			lead={`${peer.online ? "Online" : "Offline"} · ${transportLine}${agentLine} · ID ${peer.shortId}`}
			actions={
				<Button variant="outline" size="sm" disabled={refreshing} onClick={() => void refresh()}>
					<RefreshCwIcon data-icon="inline-start" className={refreshing ? "animate-spin" : undefined} />
					{peer.online ? "Refresh" : "Reconnect"}
				</Button>
			}
		>
			{error ? <Failed error={error} /> : null}

			<Section>
				<SettingsRows>
					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-alias`}>Name</FieldLabel>
							<FieldDescription>Its address stays <span className="font-mono">{peer.name}</span>, as in <span className="font-mono">main@{peer.name}</span>.</FieldDescription>
						</FieldContent>
						<Control>
							<div className="flex items-center gap-2">
								<Input
									id={`${field}-alias`}
									className={CONTROL}
									value={alias}
									onChange={(e) => setAlias(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && dirty && !saving && void save()}
								/>
								{dirty ? (
									<Button size="sm" disabled={saving} onClick={() => void save()}>
										Save
									</Button>
								) : null}
							</div>
						</Control>
					</Field>
					{peer.access ? (
						<Field orientation="responsive">
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-access`}>Access to this computer</FieldLabel>
								<FieldDescription>{ACCESS_ABOUT[peer.access]}</FieldDescription>
							</FieldContent>
							<Control>
								<AccessSelect id={`${field}-access`} value={peer.access} disabled={sharing} onChange={(access) => (access === "full" ? setWidening(true) : void share({ access }))} />
							</Control>
						</Field>
					) : null}
				</SettingsRows>
			</Section>
			<ConfirmDialog
				open={widening}
				onOpenChange={setWidening}
				title={`Give ${called} full access?`}
				description="It can then use your agents, files and settings on this computer. Do this only for a computer of your own."
				confirmLabel="Give full access"
				onConfirm={() => share({ access: "full" })}
			/>

			{peer.models ? <PeerModels peer={peer} providers={providers} busy={sharing} onChange={(patch) => void share(patch)} /> : null}

			<Section>
				<Field orientation="responsive">
					<FieldContent className="min-w-0">
						<FieldTitle>Unpair &amp; forget</FieldTitle>
						<FieldDescription>
							Disconnects {called} immediately and removes it from this computer.
						</FieldDescription>
					</FieldContent>
					<Control>
						<ConfirmButton
							variant="destructive"
							label={<><Trash2Icon data-icon="inline-start" />Unpair &amp; forget</>}
							title={`Unpair ${called}?`}
							description={`Disconnects ${called} immediately and removes it from your paired computers.`}
							confirmLabel="Unpair & forget"
							onConfirm={() => void remove()}
						/>
					</Control>
				</Field>
			</Section>
		</Page>
	);
}

/**
 * Lean `+ Pair` -> Computer dialog for Settings > Pair:
 * - Connect: paste an invite link (`pine://peer#…`) or an SSH address (`user@host`) in one smart input
 * - Invite: generate a single-use QR + link for pairing another of your own computers
 */
export function PairDialog({
	open,
	onOpenChange,
	initialTab = "connect",
	onAddSsh,
	onPaired,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	initialTab?: "connect" | "invite";
	computer?: string;
	localAgents?: string[];
	onAddSsh: (sshHost: string, access: PeerAccess) => Promise<void>;
	onPaired: () => void;
}) {
	const [tab, setTab] = useState<string>(initialTab);
	const [target, setTarget] = useState("");
	const [inviteName, setInviteName] = useState("");
	const [access, setAccess] = useState<PeerAccess>("full");
	const [created, setCreated] = useState<(PeerInvite & { link: string }) | undefined>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const [now, setNow] = useState(() => Date.now());
	const field = useId();

	useInterval(() => setNow(Date.now()), open && created ? 1000 : null);

	useEffect(() => {
		if (!open) {
			setTarget("");
			setInviteName("");
			setAccess("full");
			setCreated(undefined);
			setError(undefined);
			setBusy(false);
		} else {
			setTab(initialTab);
		}
	}, [open, initialTab]);

	const isInviteLink = (v: string) => /^(pine:\/\/|https?:\/\/)/i.test(v) || v.includes("#peer=");

	const connectTarget = async () => {
		const raw = target.trim();
		if (!raw) return;
		if (/#pair=/i.test(raw) || /^pine:\/\/pair\b/i.test(raw)) {
			setError("That's a phone or browser pairing link. Open it on the phone or browser you want to pair, or create a computer invite link here instead.");
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			if (isInviteLink(raw)) {
				const res = await api.peersJoin({
					link: raw,
					access,
					trust: "owner",
					approval: "auto",
					rateLimit: 0,
					files: true,
					agents: ["*"],
				});
				toast.add({ title: `Paired ${res.peer.label ?? res.peer.name}` });
				onPaired();
			} else {
				await onAddSsh(raw, access);
			}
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
			const res = await api.peersInvite({
				name: inviteName.trim(),
				access,
				trust: "owner",
				approval: "auto",
				rateLimit: 0,
				files: true,
				agents: ["*"],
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

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Pair a computer</DialogTitle>
					<DialogDescription>
						Connect another of your computers with a link or SSH, or create a single-use invite for this one.
					</DialogDescription>
				</DialogHeader>

				<Tabs value={tab} onValueChange={(v) => { setTab(v); setError(undefined); }} className="flex min-h-0 flex-1 flex-col gap-3">
					<TabsList className="w-full shrink-0 gap-1">
						<TabsTrigger value="connect" className="flex-1">Join or SSH</TabsTrigger>
						<TabsTrigger value="invite" className="flex-1">Create invite</TabsTrigger>
					</TabsList>

					<TabsContent value="connect" className="flex min-h-0 flex-1 flex-col gap-4">
						<DialogFields>
							{error ? <FieldError>{error}</FieldError> : null}

							<Field>
								<FieldLabel htmlFor={`${field}-target`}>Invite link or SSH address</FieldLabel>
								<Input
									id={`${field}-target`}
									placeholder="pine://peer#… or user@mac-studio.local"
									className="font-mono text-xs"
									value={target}
									onChange={(e) => setTarget(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && target.trim() && !busy && void connectTarget()}
								/>
								<FieldDescription>
									Paste a <span className="font-mono">pine://peer#…</span> invite link from another computer, or enter an SSH address (<span className="font-mono">user@host</span>) with key-based login.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-join-access`}>Its access to this computer</FieldLabel>
								<AccessSelect id={`${field}-join-access`} className="w-full" value={access} onChange={setAccess} />
								<FieldDescription>{ACCESS_ABOUT[access]}</FieldDescription>
							</Field>
						</DialogFields>
						<DialogFooter className="shrink-0">
							<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
							<Button disabled={busy || !target.trim()} onClick={() => void connectTarget()}>
								{busy ? <Spinner data-icon="inline-start" /> : null}
								Connect
							</Button>
						</DialogFooter>
					</TabsContent>

					<TabsContent value="invite" className="flex min-h-0 flex-1 flex-col gap-4">
						{created ? (
							<>
								<DialogFields>
									<div className="flex flex-col items-center gap-4 py-2">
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
								</DialogFields>
								<DialogFooter className="shrink-0">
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
										<FieldLabel htmlFor={`${field}-inv-name`}>Name in your list</FieldLabel>
										<Input
											id={`${field}-inv-name`}
											placeholder="Mac Studio, Work laptop…"
											value={inviteName}
											onChange={(e) => setInviteName(e.target.value)}
											onKeyDown={(e) => e.key === "Enter" && inviteName.trim() && !busy && void generateInvite()}
										/>
										<FieldDescription>What you call the other computer. You can change it later.</FieldDescription>
									</Field>
									<Field>
										<FieldLabel htmlFor={`${field}-inv-access`}>Its access to this computer</FieldLabel>
										<AccessSelect id={`${field}-inv-access`} className="w-full" value={access} onChange={setAccess} />
										<FieldDescription>{ACCESS_ABOUT[access]}</FieldDescription>
									</Field>
								</DialogFields>
								<DialogFooter className="shrink-0">
									<Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
									<Button disabled={busy || !inviteName.trim()} onClick={() => void generateInvite()}>
										Create invite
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
