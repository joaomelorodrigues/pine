// Adding a device, from anywhere in the app (ADR 0004, 0005): the Add a device dialog with the QR code of
// a pairing link, opened from Settings > Browser access, the menu, the Dock or `pine://pair`; the
// question when a device asks, as a toast that never takes the keyboard (an Enter typed in the
// composer must not answer it); and the toast that says visibility was paused after refusals. A
// pairing through a test service (Settings > Browser access > Test services, from `pine://pair` of a
// preview) is the same dialog and the same question, which name that service as a warning, and Allow
// takes the four digits the device shows, typed. They
// are mounted beside the app, not in Settings, so that they show wherever the owner is. The state is
// the main process's (electron/access/control.ts); only the desktop app's bridge has it.
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { CopyIcon, MonitorSmartphoneIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useInterval } from "usehooks-ts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createToastManager, Toast, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastTitle, ToastViewport, toast, useToastManager } from "@/components/ui/toast";
import { QrCode } from "@/components/qr-code";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { useAccessState } from "./access-state.ts";
import { type AccessState, bridge, type ShareAnchor } from "./bridge.ts";
import { computerWord } from "./machines.ts";
import { store, useModel } from "./model.ts";
import { anchorOf, canShareText, shareIcon, shareUrl } from "./share.ts";
import { errText } from "./text.ts";

/** The pairing the dialog shows: the link and when it stops working, and whether a device has asked with it. */
export interface Opened {
	link: string;
	expires: string;
	asked?: boolean;
}

/** What a device asking looks like: its name, as plain text, and the four digits its screen shows. */
export type Request = NonNullable<AccessState["request"]>;

/** Minutes and seconds left, as a clock: 1:58. */
const left = (ms: number) => {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Whether the dialog's code no longer works: its time is over, or the device that used it went away without an answer. */
export const isStale = (opened: Opened, state: AccessState | undefined, now: number) => now >= Date.parse(opened.expires) || Boolean(opened.asked && !state?.request && state?.pairing?.link !== opened.link);

/** The warning that a pairing goes through a test service, not the usual one: the service's address in full. */
function TestServiceWarning({ address }: { address: string }) {
	return (
		<Alert variant="destructive" data-slot="pairing-test-service">
			<TriangleAlertIcon />
			<AlertTitle>Through a test service</AlertTitle>
			<AlertDescription>
				<code className="break-all">{address}</code> is not your usual service. Pine waits there for this one pairing only.
			</AlertDescription>
		</Alert>
	);
}

/**
 * Add a device: the QR code of the pairing link while it works, and a new one once it does not. Closing it
 * cancels the pairing. `testService`: the pairing is that test service's, which the dialog says first.
 */
export function AddDeviceDialog({ opened, stale, now, testService, onClose, onNew, onCopy, onShare }: { opened?: Opened; stale: boolean; now: number; testService?: string; onClose: () => void; onNew: () => void; onCopy: () => void; onShare?: (anchor?: ShareAnchor) => void }) {
	const shareBtn = useRef<HTMLButtonElement>(null);
	const ShareGlyph = shareIcon();
	return (
		<Dialog open={Boolean(opened)} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto sm:max-w-sm">
				<div data-slot="pairing-dialog" className="contents">
					<DialogHeader>
						<DialogTitle>Add a device</DialogTitle>
						<DialogDescription>{stale ? "This code no longer works. It was already used, or the two minutes ran out." : "Scan the code with the device's camera, or send yourself the link and open it in the device's browser."}</DialogDescription>
					</DialogHeader>
					{opened && !stale ? (
						<ScrollArea className="flex min-h-56 flex-col">
							<ScrollContent className="flex flex-col gap-4">
								{testService ? <TestServiceWarning address={testService} /> : null}
								<QrCode value={opened.link} label="QR code for the pairing link" className="mx-auto w-full max-w-56 rounded-lg" />
								<p className="text-center text-sm text-muted-foreground">Works once, for <span data-slot="pairing-time" className="font-mono tabular-nums">{left(Date.parse(opened.expires) - now)}</span> more.</p>
							</ScrollContent>
						</ScrollArea>
					) : null}
					<DialogFooter className="shrink-0">
						{opened && !stale ? (
							<>
								{onShare ? (
									<Button ref={shareBtn} variant="outline" data-action="share" onClick={() => onShare(anchorOf(shareBtn.current))}>
										<ShareGlyph data-icon="inline-start" />
										Share
									</Button>
								) : null}
								<Button variant="outline" data-action="copy" onClick={onCopy}><CopyIcon data-icon="inline-start" />Copy link</Button>
							</>
						) : (
							<Button data-action="new-code" onClick={onNew}><RotateCwIcon data-icon="inline-start" />New code</Button>
						)}
					</DialogFooter>
				</div>
			</DialogContent>
		</Dialog>
	);
}

/** The questions' own toasts: apart from the passing notices, so that a notice never pushes a question out of sight. */
const questions = createToastManager();

/** How long Allow stays inert after a question appears: a click meant for what was there before never allows a device. */
export const ALLOW_AFTER_MS = 1000;

/** Allow, inert for a moment after the question it answers is shown. A new question is a new toast, and so a new wait. */
function AllowButton({ onAllow, disabled = false }: { onAllow: () => void; disabled?: boolean }) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		const t = setTimeout(() => setReady(true), ALLOW_AFTER_MS);
		return () => clearTimeout(t);
	}, []);
	return <Button size="sm" data-slot="pairing-allow" disabled={!ready || disabled} onClick={onAllow}>Allow</Button>;
}

/**
 * What a question asks: the four digits large, compared by eye before Allow. Through a test service, the
 * service named as a warning and the digits not shown: the owner types the ones the device shows (stock
 * InputOTP), Allow takes them, and the app checks them again.
 */
function QuestionBody({ request, testService, answer }: { request: Request; testService?: string; answer: Answer }) {
	const field = useId();
	const [digits, setDigits] = useState("");
	// Digits the app refused: the stock invalid state, and the boxes empty to type again.
	const [refused, setRefused] = useState(false);
	const allow = async () => {
		if (!testService) return void answer(true, request);
		if (await answer(true, request, digits)) return;
		setDigits("");
		setRefused(true);
	};
	return (
		<>
			<div className="flex items-start gap-3">
				{testService ? <TriangleAlertIcon aria-hidden="true" className="mt-0.5 shrink-0 text-destructive" /> : <MonitorSmartphoneIcon aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />}
				{/* The title and the field in one column, so that their edges line up; the deeper level, the tighter gap. */}
				<div className="flex min-w-0 flex-1 flex-col gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<ToastTitle className="wrap-anywhere"><span data-slot="pairing-device">{request.name}</span> wants to connect</ToastTitle>
						{testService ? (
							<ToastDescription data-slot="pairing-test-service">
								Through the test service <code className="break-all">{testService}</code>, not your usual service.
							</ToastDescription>
						) : (
							<ToastDescription>Allow it only if the device's screen shows these four digits:</ToastDescription>
						)}
					</div>
					{testService ? (
						<Field data-invalid={refused ? true : undefined}>
							<FieldLabel htmlFor={`${field}-digits`}>Type the four digits the device shows</FieldLabel>
							<InputOTP id={`${field}-digits`} data-slot="pairing-digits" maxLength={4} pattern={REGEXP_ONLY_DIGITS} autoComplete="off" value={digits} onChange={(next) => (setDigits(next), setRefused(false))}>
								<InputOTPGroup>
									{[0, 1, 2, 3].map((i) => <InputOTPSlot key={i} index={i} aria-invalid={refused ? true : undefined} />)}
								</InputOTPGroup>
							</InputOTP>
							{refused ? <FieldError>These are not the digits the device shows. Type them again.</FieldError> : null}
						</Field>
					) : null}
				</div>
			</div>
			{testService ? null : <p data-slot="pairing-code" className="text-center font-mono text-3xl font-semibold tracking-widest tabular-nums select-text">{request.code}</p>}
			<div className="flex justify-end gap-2">
				<Button variant="destructive" size="sm" data-slot="pairing-refuse" onClick={() => answer(false, request)}>Refuse</Button>
				<AllowButton key={request.id} disabled={Boolean(testService) && digits.length !== 4} onAllow={() => void allow()} />
			</div>
		</>
	);
}

/** An answer to a question, by its id; through a test service a yes carries the digits typed. False: the app refused it. */
type Answer = (yes: boolean, request: Request, digits?: string) => Promise<boolean> | void;

/** The toasts on screen: each a device asking, with Refuse and Allow. Each answer names its question. */
function QuestionList({ answer }: { answer: Answer }) {
	const { toasts } = useToastManager();
	return toasts.map((t) => {
		const { request, testService } = t.data as { request: Request; testService?: string };
		return (
			// No swipe: a question goes when it is answered, withdrawn or over, never by a gesture.
			<Toast key={t.id} toast={t} swipeDirection={[]} className="top-0 bottom-auto origin-top data-starting-style:[transform:translateY(-150%)] [&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)]">
				<ToastContent data-slot="pairing-request" data-test-service={testService ? "yes" : undefined} className="flex-col items-stretch gap-3">
					<QuestionBody request={request} testService={testService} answer={answer} />
				</ToastContent>
			</Toast>
		);
	});
}

/**
 * The question when a device asks: a toast at the top of the window for as long as the question
 * stands (the main process ends it when it is answered, expires or is withdrawn). Base UI's toasts
 * never move the focus, so what the owner types goes on where it went.
 */
export function PairingQuestion({ request, testService, answer }: { request?: Request; testService?: string; answer: Answer }) {
	useEffect(() => {
		if (!request) return;
		// Not "high": Base UI hides a high-priority toast from assistive technology (its live region says it instead), and the buttons with it.
		const id = questions.add({ timeout: 0, data: { request, testService } });
		return () => questions.close(id);
	}, [request?.id]);
	return (
		<ToastProvider toastManager={questions}>
			<ToastPortal>
				{/* Under the title bar, where the window's buttons are. */}
				<ToastViewport data-slot="pairing-questions" className="top-12 bottom-auto">
					<QuestionList answer={answer} />
				</ToastViewport>
			</ToastPortal>
		</ToastProvider>
	);
}

/** Visibility was paused after refusals: said once, with a way to turn it back on now. On the passing notices' toaster. */
function usePausedNotice(state: AccessState | undefined, platform: string, resume: () => void) {
	const paused = state?.paused;
	useEffect(() => {
		if (!paused) return;
		const id = toast.add({
			title: "Visibility paused after 3 refusals",
			description: `For an hour, this ${computerWord(platform)} is hidden on this network and accepts only requests with a code.`,
			type: "warning",
			timeout: 0,
			actionProps: { children: "Turn on now", onClick: resume },
		});
		return () => toast.close(id);
	}, [paused]);
}

/** The parts above, wired to the bridge and the store. Nothing where the bridge has no browser access (the web client, the mobile app). */
export function DevicePairing() {
	const s = useModel(store);
	const has = typeof bridge.onAccess === "function";
	const [state, answered] = useAccessState({
		on: has,
		told: (next) => {
			if (next.request && store.devicePairing && !store.devicePairing.asked) {
				store.devicePairing = { ...store.devicePairing, asked: true };
				store.touch();
			}
		},
	});
	const [now, setNow] = useState(Date.now);
	const opened = s.devicePairing;
	useInterval(() => setNow(Date.now()), opened ? 1000 : null);
	useEffect(() => setNow(Date.now()), [opened?.link]);
	usePausedNotice(state, s.platform, () => void store.attempt(() => answered(bridge.setAccess!({ visible: true }))));
	if (!has) return null;

	const answer: Answer = async (yes, request, digits) => {
		if (store.devicePairing) (store.devicePairing = undefined), store.touch();
		// Digits that are not the device's are refused by the app and the question stands: the question says so itself.
		if (digits !== undefined) return bridge.answerPairing!(yes, request.id, digits).then(() => true, () => false);
		await store.attempt(() => bridge.answerPairing!(yes, request.id));
		return true;
	};
	return (
		<>
			{/* Put away while a device asks, so that nothing stands over the question. */}
			<AddDeviceDialog
				opened={state?.request ? undefined : opened}
				stale={opened ? isStale(opened, state, now) : false}
				now={now}
				testService={state?.testService}
				onClose={() => s.closePairing()}
				onNew={() => void s.addDevice()}
				onCopy={() => void bridge.copyPairingLink!().then(() => store.flash("Link copied.", "good", 3000), (e: unknown) => store.flash(errText(e), "bad"))}
				onShare={canShareText() && opened ? (anchor) => void shareUrl(opened.link, { title: "Pair with Pine", anchor }) : undefined}
			/>
			<PairingQuestion request={state?.request} testService={state?.testService} answer={answer} />
		</>
	);
}
