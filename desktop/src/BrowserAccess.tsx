// Settings > Browser access: the owner's side of reaching this computer's pine from a browser. The
// switch, whether this computer is visible on the network, whether the app waits at the meeting
// service, "Add a device" (whose dialog and the question when a device asks are DevicePairing.tsx's,
// shown anywhere in the app), and the paired devices. The state is the main process's
// (electron/access/control.ts), read through the bridge and told again each time it changes.
import { LaptopIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";
import { useInterval } from "usehooks-ts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ConfirmButton } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useAccessState } from "./access-state.ts";
import { type AccessChange, type AccessDevice, type AccessState, bridge } from "./bridge.ts";
import { computerWord } from "./machines.ts";
import { store, useModel } from "./model.ts";
import { Disclosure, FLUSH_LIST, Section, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { ago, errText } from "./text.ts";

/** What the section does: each a call of the bridge in the app, a stand-in in a story. */
export interface AccessActions {
	set(change: AccessChange): Promise<void>;
	/** Opens a pairing; the Add a device dialog shows it. */
	add(): void;
	remove(id: string): void;
}

export const ACCESS_STATUS = {
	off: { text: "off", variant: "secondary" },
	waiting: { text: "waiting", variant: "default" },
	unreachable: { text: "cannot reach the service", variant: "destructive" },
} as const;

/** How a device is connected, in the owner's words. */
const PATH = { lan: "same network", ipv4: "direct, IPv4", ipv6: "direct, IPv6", relay: "relayed" } as const;

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

/** What a device row says under its name: the day it was paired, and its last connection or how it is connected now. */
export function deviceLine(d: AccessDevice, now: number): string {
	const paired = `Paired ${day(d.paired)}`;
	if (d.connected) return d.connected.path ? `${paired} · ${PATH[d.connected.path]}` : paired;
	return d.seen ? `${paired} · last connected ${ago(Date.parse(d.seen), now)}` : `${paired} · never connected`;
}

export function AccessDevicesSection({
	state,
	now,
	actions,
	title = "Devices",
	showAdd = true,
}: {
	state: AccessState;
	now: number;
	actions: AccessActions;
	title?: string;
	showAdd?: boolean;
}) {
	return (
		<Section
			title={title}
			data-find="access-devices"
			flush={state.devices.length > 0}
			actions={
				showAdd ? (
					<Button variant="outline" size="sm" data-action="add-device" disabled={state.status === "off"} onClick={actions.add}>
						<PlusIcon data-icon="inline-start" />
						Add a device
					</Button>
				) : undefined
			}
		>
			{state.devices.length ? (
				<ItemGroup className={FLUSH_LIST}>
					{state.devices.map((d, idx) => (
						<Fragment key={d.id}>
							{idx > 0 ? <ItemSeparator className="my-0" /> : null}
							<SettingsItem
								variant="default"
								data-slot="access-device"
								data-device={d.id}
								data-connected={d.connected ? (d.connected.path ?? "yes") : "no"}
								media={<LaptopIcon />}
								mediaVariant="icon"
								title={
									<>
										<span className="min-w-0 wrap-anywhere">{d.name}</span>
										{d.connected ? <Badge>connected now</Badge> : null}
									</>
								}
								description={deviceLine(d, now)}
								actions={
									<ConfirmButton
										label="Remove"
										action="remove"
										title={`Remove ${d.name}?`}
										description="This disconnects the device right away. You'll need to pair it again before it can reconnect."
										confirmLabel="Remove"
										confirmAction="confirm"
										onConfirm={() => actions.remove(d.id)}
									/>
								}
							/>
						</Fragment>
					))}
				</ItemGroup>
			) : (
				<Empty className="border-0 py-6">
					<EmptyHeader>
						<EmptyMedia variant="icon"><LaptopIcon /></EmptyMedia>
						<EmptyTitle>No paired devices</EmptyTitle>
						<EmptyDescription>Pair a phone or browser by scanning a QR code or opening a pairing link so it can connect here.</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
		</Section>
	);
}

export function AccessAdvancedFields({
	state,
	computer,
	actions,
	onError,
	hideService = false,
}: {
	state: AccessState;
	computer: string;
	actions: AccessActions;
	onError?: (msg: string | undefined) => void;
	hideService?: boolean;
}) {
	const field = useId();
	const [service, setService] = useState(state.service);
	const [serviceError, setServiceError] = useState<string>();
	useEffect(() => setService(state.service), [state.service]);
	const saveService = async () => {
		setServiceError(undefined);
		try {
			await actions.set({ service });
		} catch (e) {
			setServiceError(errText(e));
		}
	};
	const change = (what: AccessChange) => void actions.set(what).then(() => onError?.(undefined), (e: unknown) => onError?.(errText(e)));

	return (
		<>
			{!hideService ? (
				<Field data-setting="access-service" data-invalid={serviceError ? true : undefined}>
					<FieldLabel htmlFor={`${field}-service`}>Connection service</FieldLabel>
					<InputGroup>
						<InputGroupInput id={`${field}-service`} className="font-mono text-xs" placeholder="https://" value={service} aria-invalid={serviceError ? true : undefined} onChange={(e) => setService(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveService()} />
						<InputGroupAddon align="inline-end">
							<InputGroupButton variant="outline" data-action="save" disabled={service.trim() === state.service} onClick={() => void saveService()}>Save</InputGroupButton>
						</InputGroupAddon>
					</InputGroup>
					<FieldDescription>Helps your devices find this {computer} and relays encrypted traffic when a direct link isn't possible. Changing it requires pairing devices again.</FieldDescription>
					{serviceError ? <FieldError>{serviceError}</FieldError> : null}
				</Field>
			) : null}

			{/*
			  Last, as a stock choice card (a FieldLabel around its Field): wrapped in a row div so SettingsRows'
			  divide-y hairline and vertical inset surround the card instead of colliding with its own border.
			*/}
			<div>
				<FieldLabel htmlFor={`${field}-test`}>
					<Field orientation="horizontal" data-setting="access-test-services">
						<FieldContent>
							<FieldTitle>
								Test services
								<Badge variant="destructive" className="h-4">sensitive</Badge>
							</FieldTitle>
							<FieldDescription>Lets unreleased preview builds of Pine's web app pair through their own test servers instead of your normal service. Anyone who submits a code change can publish a preview, so turn this on only while testing.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-test`} data-slot="access-test-services" checked={state.testServices === true} onCheckedChange={(testServices) => change({ testServices })} />
					</Field>
				</FieldLabel>
			</div>
		</>
	);
}

export function AccessTurnOnDialog({
	open,
	onOpenChange,
	computer,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	computer: string;
	onConfirm: (openAtLogin: boolean) => void;
}) {
	const field = useId();
	const [login, setLogin] = useState(true);
	useEffect(() => {
		if (open) setLogin(true);
	}, [open]);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden">
				<div data-slot="access-turn-on" className="contents">
					<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
						<AlertDialogHeader>
							<AlertDialogTitle>Allow remote connections?</AlertDialogTitle>
							<AlertDialogDescription>This {computer} will stay ready at the connection service so your paired devices can connect while Pine is open.</AlertDialogDescription>
						</AlertDialogHeader>
						<Field orientation="horizontal">
							<Checkbox id={`${field}-login-first`} checked={login} onCheckedChange={setLogin} />
							<FieldLabel htmlFor={`${field}-login-first`}>Open Pine at login</FieldLabel>
						</Field>
					</div>
					<AlertDialogFooter className="shrink-0">
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogPrimitive.Close render={<AlertDialogAction data-action="confirm" />} onClick={() => onConfirm(login)}>Turn on</AlertDialogPrimitive.Close>
					</AlertDialogFooter>
				</div>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/**
 * The section as it is drawn from a state: the page's own state stays in the dialogs (the address
 * being written, the checkbox of the first turn on). `now` is the clock the time left is counted on.
 * `platform` names this computer: "This Mac" on macOS, "This computer" elsewhere.
 */
export function BrowserAccessView({ state, now, platform, actions }: { state: AccessState; now: number; platform: string; actions: AccessActions }) {
	const computer = computerWord(platform);
	const field = useId();
	const [turningOn, setTurningOn] = useState(false);
	const [error, setError] = useState<string>();

	const status = ACCESS_STATUS[state.status];
	/** A change from a switch or a dialog; what went wrong is said under the switch. */
	const change = (what: AccessChange) => void actions.set(what).then(() => setError(undefined), (e: unknown) => setError(errText(e)));
	// "Open Pine at login" is offered when access is turned on the first time: no device yet, and the app not opened at login.
	const first = state.devices.length === 0 && !state.openAtLogin;
	const turn = (on: boolean) => (on && first ? setTurningOn(true) : change({ enabled: on }));

	const s = useModel(store);
	const find = s.settingsFind?.find;
	const openAdvanced = Boolean(
		state.testServices ||
		state.problem?.kind === "address" ||
		(find && ["access-service", "access-test-services"].some((n) => find.includes(n))),
	);

	return (
		<>
			{state.problem || error ? (
				<Alert variant="destructive" data-slot="access-problem">
					<TriangleAlertIcon />
					<AlertDescription>{error ?? state.problem?.message}</AlertDescription>
				</Alert>
			) : null}
			<Section title={`This ${computer}`} data-find="access-computer">
				<SettingsRows>
					<Field orientation="horizontal" data-setting="access">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-on`}>
								Browser access
								<Badge data-slot="access-status" data-state={state.status} variant={status.variant}>{status.text}</Badge>
							</FieldLabel>
							<FieldDescription>
								{state.status === "unreachable"
									? `Pine can't reach the service that helps your paired devices find this ${computer}. It'll keep trying, and everything else works as usual.`
									: "Use your Pine chats from a paired phone or browser anywhere over an end-to-end encrypted connection (directly when possible, or through an encrypted relay otherwise). When off, Pine doesn't contact any service and blocks all remote connections."}
							</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-on`} data-slot="access-switch" checked={state.enabled} disabled={state.problem?.kind === "keychain"} onCheckedChange={turn} />
					</Field>
					<Field orientation="horizontal" data-setting="access-visible" data-disabled={state.enabled ? undefined : true}>
						<FieldContent>
							<FieldLabel htmlFor={`${field}-visible`}>Visible on this network</FieldLabel>
							<FieldDescription>
								{state.paused
									? `Paused until ${new Date(state.paused).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} because 3 pairing requests were turned down. Turn this back on to unpause it now.`
									: `Lets the Pine app on a phone on your network spot this ${computer} and ask to pair without a code. You still confirm by matching four digits on both screens.`}
							</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-visible`} data-slot="access-visible" checked={state.visible && !state.paused} disabled={!state.enabled} onCheckedChange={(visible) => change({ visible })} />
					</Field>
					<Field orientation="horizontal" data-setting="access-login">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-login`}>Open Pine at login</FieldLabel>
							<FieldDescription>Starts Pine automatically when you sign in, so your paired devices can still reach this {computer} after a restart.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-login`} data-slot="access-login" checked={state.openAtLogin} onCheckedChange={(openAtLogin) => change({ openAtLogin })} />
					</Field>
				</SettingsRows>
			</Section>

			<AccessDevicesSection state={state} now={now} actions={actions} />

			<Disclosure
				title="Advanced network & testing"
				about="Change the connection service or allow preview test builds."
				badge={state.testServices ? <Badge variant="destructive" className="h-4">test services on</Badge> : undefined}
				openWhen={openAdvanced}
			>
				<SettingsRows>
					<AccessAdvancedFields state={state} computer={computer} actions={actions} onError={setError} />
				</SettingsRows>
			</Disclosure>

			<AccessTurnOnDialog
				open={turningOn}
				onOpenChange={setTurningOn}
				computer={computer}
				onConfirm={(openAtLogin) => change({ enabled: true, openAtLogin })}
			/>
		</>
	);
}

/** The section while its state loads: its cards, each a title and the shape of its rows, from stock Skeleton blocks. */
export function BrowserAccessSkeleton() {
	return (
		<>
			{[3, 1, 1].map((rows, i) => (
				<Section key={i} data-slot="access-skeleton" title={<Skeleton className="h-4 w-36" />}>
					<SettingsRows>
						{Array.from({ length: rows }, (_, r) => (
							<div key={r} className="flex items-center gap-4">
								<div className="flex flex-1 flex-col gap-1.5">
									<Skeleton className="h-4 w-1/3" />
									<Skeleton className="h-4 w-2/3" />
								</div>
								<Skeleton className="h-5 w-9 rounded-full" />
							</div>
						))}
					</SettingsRows>
				</Section>
			))}
		</>
	);
}

/** The state could not be read: what went wrong, where the section would be. */
export function BrowserAccessFailed({ error }: { error: string }) {
	return (
		<Alert variant="destructive" data-slot="access-load-error">
			<TriangleAlertIcon />
			<AlertDescription>Could not load browser access: {error}</AlertDescription>
		</Alert>
	);
}

export function useBrowserAccess(on: boolean): { state?: AccessState; loadError?: string; now: number; actions: AccessActions } {
	const [loadError, setLoadError] = useState<string>();
	const [state, answered] = useAccessState({ on, failed: (e) => setLoadError(errText(e)) });
	const [now, setNow] = useState(Date.now);
	useInterval(() => setNow(Date.now()), on && state?.devices.length ? 1000 : null);
	const actions: AccessActions = {
		async set(change) {
			await answered(bridge.setAccess!(change));
		},
		add: () => void store.addDevice(),
		remove: (id) => void store.attempt(() => bridge.removeDevice!(id)),
	};
	return { state, loadError, now, actions };
}

/** The section in the app: the state from the bridge, told again on every change; the calls made through it. */
export function BrowserAccess() {
	const { state, loadError, now, actions } = useBrowserAccess(true);
	if (!state) return loadError ? <BrowserAccessFailed error={loadError} /> : <BrowserAccessSkeleton />;
	return <BrowserAccessView state={state} now={now} platform={store.platform} actions={actions} />;
}
