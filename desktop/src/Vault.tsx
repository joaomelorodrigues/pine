// Settings › Vault: the owner's password vault (Bitwarden or Vaultwarden), whose logins agents use on websites
// without seeing them. What is typed here goes to the vault's own program on pine's computer and is not kept.
import { KeyRoundIcon, LockIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ConfirmButton } from "@/components/confirm-dialog";
import { Pulse } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ItemGroup } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type VaultState } from "./api.ts";
import { store, useModel } from "./model.ts";
import { Control, DialogFields, Failed, FLUSH_LIST, Page, Section, SettingsDialog as DialogContent, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { errText, plural } from "./text.ts";
import { useLoad } from "./use-load.ts";

/** Connect a vault, or (`unlock`) open the connected one. The password leaves the form as soon as it was sent. */
function VaultDialog({ unlock, was, onDone, onClose }: { unlock: boolean; was?: VaultState; onDone: (s: VaultState) => void; onClose: () => void }) {
	const id = useId();
	const [f, setF] = useState({ server: "", email: "", folder: "Pine", password: "", code: "" });
	const [wantsCode, setWantsCode] = useState(false);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const ready = f.password && (unlock || (f.server.trim() && f.email.trim() && (!wantsCode || f.code.trim())));
	const submit = async (e: FormEvent) => {
		e.preventDefault();
		if (!ready || busy) return;
		setBusy(true);
		setError("");
		try {
			const now = await api.vaultDo(unlock ? { action: "unlock", password: f.password } : { action: "connect", server: f.server, email: f.email, folder: f.folder, password: f.password, ...(f.code ? { code: f.code } : {}) });
			// The password stays for the second try only where the vault asked for a code.
			if (now.code) return void (setWantsCode(true), f.code && setError("That code was not accepted. Enter a new one."));
			setF({ ...f, password: "", code: "" });
			onDone(now);
		} catch (e) {
			setF({ ...f, password: "", code: "" });
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};
	const field = (key: keyof typeof f, label: string, about: string, props: React.ComponentProps<typeof Input> = {}) => (
		<Field>
			<FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
			<Input id={`${id}-${key}`} autoComplete="off" spellCheck={false} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} {...props} />
			{about ? <FieldDescription>{about}</FieldDescription> : null}
		</Field>
	);
	return (
		<Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<DialogContent data-dialog="vault" className="sm:max-w-lg">
				<form className="contents" onSubmit={(e) => void submit(e)}>
					<DialogHeader>
						<DialogTitle>{unlock ? "Unlock the vault" : "Connect a vault"}</DialogTitle>
						<DialogDescription>
							{unlock ? `For ${was?.email}. ` : "Bitwarden or your own Vaultwarden. "}
							Pine does not keep your master password. The vault stays open until you lock it or Pine stops.
							{was?.download ? ` The first time, Pine downloads Bitwarden's own program for this (${Math.round(was.download / 1e6)} MB).` : ""}
						</DialogDescription>
					</DialogHeader>
					<DialogFields>
						{error ? <Failed error={error} /> : null}
						{unlock ? null : (
							<>
								{field("server", "Server", "Bitwarden's own: https://vault.bitwarden.com, or https://vault.bitwarden.eu.", { autoFocus: true, className: "font-mono", placeholder: "https://vault.example.com" })}
								{field("email", "Email", "", { type: "email" })}
							</>
						)}
						{field("password", "Master password", "", { type: "password", autoFocus: unlock })}
						{wantsCode ? field("code", "Two-step code", "Six digits from your authenticator app.", { inputMode: "numeric", autoFocus: true, className: "font-mono" }) : null}
						{unlock ? null : field("folder", "Folder or collection for agents", "Agents can only use the logins in it. Make one just for them, rather than one that holds everything.")}
					</DialogFields>
					<DialogFooter>
						<DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>Cancel</DialogClose>
						<Button type="submit" disabled={!ready || busy}>{busy ? <><Pulse label="Working" data-icon="inline-start" />{was?.download ? "Downloading and connecting" : unlock ? "Unlocking" : "Connecting"}</> : unlock ? "Unlock" : "Connect"}</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export function VaultPage() {
	const s = useModel(store);
	const load = useLoad(() => api.vault());
	const [now, setNow] = useState<VaultState>();
	const [dialog, setDialog] = useState<"connect" | "unlock">();
	const [busy, setBusy] = useState(false);
	const [updating, setUpdating] = useState(false);
	const v = now ?? load.data;
	const act = (action: "lock" | "sync" | "update" | "disconnect") => {
		setBusy(true);
		setUpdating(action === "update");
		void s.attempt(() => api.vaultDo({ action })).then((x) => x && setNow(x)).finally(() => (setBusy(false), setUpdating(false)));
	};
	const host = v?.server?.replace(/^https:\/\//, "");
	return (
		<Page title="Vault" lead="Let agents sign in to websites with logins from your password manager. Pine fills them in without showing the agent the password.">
			{load.error && !v ? <Failed error={load.error} /> : !v ? <Skeleton className="h-24 w-full rounded-xl" /> : (
				<>
					<Section title="Password manager" data-find="vault">
						<SettingsRows>
							<Field orientation="responsive" data-setting="vault" data-state={v.status}>
								<FieldContent className="min-w-0">
									<FieldTitle>
										{v.status === "none" ? "Bitwarden or Vaultwarden" : host}
										{v.status === "none" ? null : <Badge variant={v.status === "open" ? "default" : "secondary"} className="h-4">{v.status === "open" ? "unlocked" : "locked"}</Badge>}
									</FieldTitle>
									<FieldDescription>
										{v.status === "none"
											? v.missing ?? "Connect your vault, then put the logins agents may use in one folder or collection of it. Nothing else is offered to them."
											: v.status === "locked"
												? `${v.email}. Agents cannot sign in anywhere until you unlock it.`
												: `${v.email}. Stays open until you lock it or Pine stops.`}
									</FieldDescription>
								</FieldContent>
								<Control>
									{v.status === "none" ? <Button data-create="" data-action="connect" className="min-w-23" disabled={Boolean(v.missing)} onClick={() => setDialog("connect")}>Connect</Button> : (
										<>
											<ConfirmButton
												label="Disconnect"
												size="default"
												variant="ghost"
												action="disconnect"
												disabled={busy}
												title="Disconnect the vault?"
												description="Pine forgets this account on this computer. Nothing in your vault changes."
												confirmLabel="Disconnect"
												onConfirm={() => act("disconnect")}
											/>
											{v.status === "open" ? <Button variant="outline" data-action="lock" disabled={busy} onClick={() => act("lock")}><LockIcon data-icon="inline-start" />Lock</Button> : <Button data-create="" data-action="unlock" className="min-w-23" disabled={Boolean(v.missing)} onClick={() => setDialog("unlock")}>Unlock</Button>}
										</>
									)}
								</Control>
							</Field>
							{v.version ? (
								<Field orientation="responsive" data-setting="vault-program" data-state={v.newer ? "newer" : "latest"}>
									<FieldContent className="min-w-0">
										<FieldTitle>
											Bitwarden's program
											{v.newer ? <Badge className="h-4">update available</Badge> : null}
										</FieldTitle>
										<FieldDescription>{v.newer ? `Version ${v.newer} is out; Pine uses ${v.version}. Updating locks the vault, so you unlock it once more.` : `Version ${v.version}.`}</FieldDescription>
									</FieldContent>
									{v.newer ? (
										<Control>
											<Button variant="outline" data-action="update" className="min-w-23" disabled={busy} onClick={() => act("update")}>{updating ? <><Pulse label="Updating" data-icon="inline-start" />Updating</> : "Update"}</Button>
										</Control>
									) : null}
								</Field>
							) : null}
						</SettingsRows>
					</Section>
					{v.status === "open" ? (
						<Section
							title="Logins agents can use"
							about={`From "${v.folder}" in your vault. Each is offered only on the sites saved with it, and you are asked each time unless you always allow it. Logins that ask for your master password again are left out.`}
							flush
							actions={<Button variant="outline" size="sm" data-action="sync" disabled={busy} onClick={() => act("sync")}>Sync now</Button>}
						>
							{v.logins?.length ? (
								<ItemGroup className={FLUSH_LIST} aria-label={plural(v.logins.length, "login")}>
									{v.logins.map((l, i) => <SettingsItem key={i} variant="default" data-login={l.name} title={l.name} description={[l.username || "no username", l.sites.join(", ") || "No website saved, so it is offered nowhere."]} />)}
								</ItemGroup>
							) : (
								<Empty>
									<EmptyHeader>
										<EmptyMedia variant="icon"><KeyRoundIcon /></EmptyMedia>
										<EmptyTitle>{v.logins ? "No logins yet" : `Nothing named "${v.folder}"`}</EmptyTitle>
										<EmptyDescription>{v.logins ? `Move a login into "${v.folder}" in your vault, then sync.` : `Make a folder or collection named "${v.folder}" in your vault, put the logins for agents in it, then sync.`}</EmptyDescription>
									</EmptyHeader>
								</Empty>
							)}
						</Section>
					) : null}
				</>
			)}
			{dialog ? <VaultDialog unlock={dialog === "unlock"} was={v} onClose={() => setDialog(undefined)} onDone={(x) => (setNow(x), setDialog(undefined))} /> : null}
		</Page>
	);
}
