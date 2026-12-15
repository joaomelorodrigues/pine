// Peer detail sheet, pending invites list, and pairing dialog used by Settings > Pair.
// One model for every peer — no human vs machine split. Every peer carries the same permission sheet:
// trust (untrusted ~u sandbox vs owner), exposed local agents, approval (ask vs auto), hourly quota, and file handoff.
import {
	CopyIcon,
	LaptopIcon,
	RefreshCwIcon,
	Trash2Icon,
} from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";
import { useInterval } from "usehooks-ts";
import { ConfirmButton } from "@/components/confirm-dialog";
import { QrCode } from "@/components/qr-code";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { cn } from "cn";
import { api, type PeerApproval, type PeerInvite, type PeerSummary, type PeerTrust } from "./api.ts";
import { isPeerHost } from "./machines.ts";
import { CONTROL, Control, DialogFields, Disclosure, Failed, FLUSH_LIST, PICKER, Page, Section, SettingsDialog as DialogContent, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText } from "./text.ts";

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
	backLabel = "Pair",
	computer = "computer",
	switchHost,
	isActive = false,
	onForgetHost,
}: {
	peer: PeerSummary;
	localAgents: string[];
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
			toast.add({ title: next === "owner" ? `Set ${peer.name} to full control` : `Set ${peer.name} to ask first` });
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
		const wasOffline = !peer.online;
		setRefreshing(true);
		setError(undefined);
		try {
			await api.peersRefresh(peer.name);
			onChanged();
			toast.add({ title: wasOffline ? `Connected to ${peer.name}` : "Agents refreshed" });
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

	const transportLine =
		peer.transport === "ssh"
			? `SSH (${peer.sshHost ?? ""})`
			: "Direct P2P";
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
					<span>{peer.name}</span>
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

			<section className="flex min-w-0 flex-col gap-2">
				<header>
					<h2 className="font-semibold">What {peer.name} can do on this {computer}</h2>
				</header>
				<div className="grid grid-cols-1 gap-3 @md/settings:grid-cols-2">
					<button
						type="button"
						disabled={saving}
						data-slot="trust-owner"
						aria-pressed={trust === "owner"}
						onClick={() => void applyPreset("owner")}
						className={cn(
							"flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
							trust === "owner" ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50",
						)}
					>
						<div className="flex w-full items-center justify-between gap-2">
							<span className="font-medium">Full control (my computer)</span>
							{trust === "owner" ? <Badge variant="secondary">Selected</Badge> : null}
						</div>
						<p className="text-xs leading-relaxed text-muted-foreground">
							Use all agents, transfer files, and switch to this {computer} directly.
						</p>
					</button>
					<button
						type="button"
						disabled={saving}
						data-slot="trust-untrusted"
						aria-pressed={trust === "untrusted"}
						onClick={() => void applyPreset("untrusted")}
						className={cn(
							"flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
							trust === "untrusted" ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50",
						)}
					>
						<div className="flex w-full items-center justify-between gap-2">
							<span className="font-medium">Ask first (guest)</span>
							{trust === "untrusted" ? <Badge variant="secondary">Selected</Badge> : null}
						</div>
						<p className="text-xs leading-relaxed text-muted-foreground">
							Can only message agents you share; every request waits for your approval.
						</p>
					</button>
				</div>
			</section>

			<Disclosure
				title="Advanced"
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

					{/* Wrap FieldSet so SettingsRows' divide-y border-top + padding apply above <legend>. */}
					<div>
						<FieldSet>
							<FieldLegend variant="label">Local agents exposed to {peer.name}</FieldLegend>
							<FieldDescription>Choose which of your local agents {peer.name} may call.</FieldDescription>
							<div className="flex flex-col gap-2 pt-1">
								<label className="flex items-center gap-2">
									<Checkbox checked={allAgentsChecked} onCheckedChange={() => toggleAgent("*")} />
									<span>All local agents (*)</span>
								</label>
								{!allAgentsChecked
									? localAgents.map((id) => (
											<label key={id} className="flex items-center gap-2">
												<Checkbox checked={agents.includes(id)} onCheckedChange={() => toggleAgent(id)} />
												<span className="font-mono text-xs">{id}</span>
											</label>
										))
									: null}
							</div>
						</FieldSet>
					</div>

					<div className="flex flex-wrap items-center justify-end gap-2">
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

/**
 * Lean `+ Pair` -> Computer dialog for Settings > Pair:
 * - Connect: paste an invite link (`pine://peer#…`) or an SSH address (`user@host`) in one smart input
 * - Invite: generate a single-use QR + link with simple My computer / Someone else choice
 * Nearby computers on the local Wi-Fi live inline in the Devices list on PairPage (no duplicate here).
 * Phone & browser pairing opens the QR dialog directly from the `+ Pair` menu (no detour tab here).
 */
export function PairDialog({
	open,
	onOpenChange,
	initialTab = "connect",
	computer = "computer",
	localAgents,
	onAddSsh,
	onPaired,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	initialTab?: "connect" | "invite";
	computer?: string;
	localAgents: string[];
	onAddSsh: (sshHost: string) => Promise<void>;
	onPaired: () => void;
}) {
	const [tab, setTab] = useState<string>(initialTab);
	const [myComputer, setMyComputer] = useState(false);
	const [target, setTarget] = useState("");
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
			setTarget("");
			setMyComputer(false);
			setInviteName("");
			setInviteTrust("untrusted");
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
		setBusy(true);
		setError(undefined);
		try {
			if (isInviteLink(raw)) {
				const trust: PeerTrust = myComputer ? "owner" : "untrusted";
				const res = await api.peersJoin({
					link: raw,
					trust,
					...(trust === "owner" ? { approval: "auto", rateLimit: 0, files: true, agents: ["*"] } : {}),
				});
				toast.add({ title: `Paired ${res.peer.name}` });
				onPaired();
			} else {
				await onAddSsh(raw);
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

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Pair a computer</DialogTitle>
					<DialogDescription>
						Join another computer with a link or SSH, or create a single-use invite for this one.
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
								<FieldLabel htmlFor={`${field}-target`}>Invite link you received or SSH address</FieldLabel>
								<Input
									id={`${field}-target`}
									placeholder="pine://peer#… or user@mac-studio.local"
									className="font-mono text-xs"
									value={target}
									onChange={(e) => setTarget(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && target.trim() && !busy && void connectTarget()}
								/>
								<FieldDescription>
									Paste a <span className="font-mono">pine://peer#…</span> invite link, or an SSH address (<span className="font-mono">user@host</span>).
								</FieldDescription>
							</Field>

							{isInviteLink(target.trim()) ? (
								<Field orientation="horizontal">
									<Checkbox
										id={`${field}-owner`}
										checked={myComputer}
										onCheckedChange={(v) => setMyComputer(v === true)}
									/>
									<FieldContent>
										<FieldLabel htmlFor={`${field}-owner`}>Also give it full control on this {computer}</FieldLabel>
										<FieldDescription>
											Check only if this is another of your own computers. Otherwise this {computer} stays private until you share agents.
										</FieldDescription>
									</FieldContent>
								</Field>
							) : null}
						</DialogFields>
						<DialogFooter>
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
										<FieldLabel htmlFor={`${field}-inv-name`}>Name in your list</FieldLabel>
										<Input
											id={`${field}-inv-name`}
											placeholder="mac-studio, alice…"
											value={inviteName}
											onChange={(e) => setInviteName(e.target.value)}
										/>
										<FieldDescription>
											How the invited computer will appear in your Devices list and agent addresses (e.g.{" "}
											<span className="font-mono">dev@mac-studio</span>). Only visible to you.
										</FieldDescription>
									</Field>
									<FieldSet>
										<FieldLegend variant="label">What they can do on this {computer}</FieldLegend>
										<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
											<button
												type="button"
												aria-pressed={inviteTrust === "owner"}
												onClick={() => setInviteTrust("owner")}
												className={cn(
													"flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
													inviteTrust === "owner" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50",
												)}
											>
												<span className="font-medium">Full control (my computer)</span>
												<span className="text-xs text-muted-foreground">Use all agents, transfer files, and switch to this {computer} directly.</span>
											</button>
											<button
												type="button"
												aria-pressed={inviteTrust === "untrusted"}
												onClick={() => setInviteTrust("untrusted")}
												className={cn(
													"flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
													inviteTrust === "untrusted" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50",
												)}
											>
												<span className="font-medium">Ask first (guest)</span>
												<span className="text-xs text-muted-foreground">Can only message agents you share; every request waits for your approval.</span>
											</button>
										</div>
									</FieldSet>
								</DialogFields>
								<DialogFooter>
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
