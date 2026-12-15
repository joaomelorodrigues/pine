// Global ADR 0005 LAN peer pairing confirmation toast (4-digit SAS code, 1-second inert Allow button).
// Mounted beside <DevicePairing /> in main.tsx so LAN pairing requests show wherever the owner is in the app.
import { Link2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { createToastManager, Toast, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastTitle, ToastViewport, toast, useToastManager } from "@/components/ui/toast";
import { api, type PeerLanOutgoing, type PeerLanRequest, type PeerTrust } from "./api.ts";
import { ALLOW_AFTER_MS } from "./DevicePairing.tsx";
import { store, useModel } from "./model.ts";
import { errText } from "./text.ts";

const peerQuestions = createToastManager();

function AllowButtons({ onAllow, disabled = false }: { onAllow: (trust: PeerTrust) => void; disabled?: boolean }) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		const t = setTimeout(() => setReady(true), ALLOW_AFTER_MS);
		return () => clearTimeout(t);
	}, []);
	return (
		<>
			<Button size="sm" variant="outline" data-slot="peer-pairing-allow-sandbox" disabled={!ready || disabled} onClick={() => onAllow("untrusted")}>
				Ask first
			</Button>
			<Button size="sm" data-slot="peer-pairing-allow" disabled={!ready || disabled} onClick={() => onAllow("owner")}>
				Full control
			</Button>
		</>
	);
}

function PeerQuestionToasts() {
	const { toasts } = useToastManager();
	return (
		<ToastPortal>
			{/* Match DevicePairing (ADR 0005): pinned below the title bar, non-swipeable, never collides with bottom notices. */}
			<ToastViewport data-slot="peer-pairing-questions" className="top-12 bottom-auto">
				{toasts.map((t) => (
					<Toast
						key={t.id}
						toast={t}
						swipeDirection={[]}
						className="top-0 bottom-auto origin-top data-starting-style:[transform:translateY(-150%)] [&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)]"
					>
						<ToastContent data-slot="peer-pairing-request" className="flex-col items-stretch gap-3">
							{t.description}
						</ToastContent>
					</Toast>
				))}
			</ToastViewport>
		</ToastPortal>
	);
}

function outgoingPairingDescription(o: PeerLanOutgoing, onCancel: () => void) {
	return (
		<>
			<div className="flex items-start gap-3">
				<Spinner className="mt-0.5 shrink-0 text-muted-foreground" />
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<ToastTitle className="wrap-anywhere">Pairing with Pine {o.shortId}</ToastTitle>
					<ToastDescription>
						{o.code
							? "Confirm on the other Pine only if it shows these four digits:"
							: "Connecting on this network…"}
					</ToastDescription>
				</div>
			</div>
			{o.code ? (
				<p data-slot="peer-outgoing-sas-code" className="text-center font-mono text-3xl font-semibold tracking-widest tabular-nums select-text">
					{o.code}
				</p>
			) : null}
			<div className="flex justify-end">
				<Button size="sm" variant="outline" data-slot="peer-pairing-cancel" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</>
	);
}

export function PeerPairingToast() {
	const s = useModel(store);
	const shownIds = useRef(new Map<string, string>());
	const shownOutgoing = useRef(new Map<string, { toastId: string; code?: string }>());
	const pending = s.peerLanRequests;
	const outgoing = s.peerLanOutgoing;

	useEffect(() => {
		const current = new Set(pending.map((r) => r.id));
		for (const [reqId, toastId] of shownIds.current) {
			if (!current.has(reqId)) {
				peerQuestions.close(toastId);
				shownIds.current.delete(reqId);
			}
		}
		for (const req of pending) {
			if (shownIds.current.has(req.id)) continue;
			const answer = async (allow: boolean, r: PeerLanRequest, trust?: PeerTrust) => {
				try {
					const res = await api.peersAnswerNearby(r.id, allow, trust ? { trust } : undefined);
					const tid = shownIds.current.get(r.id);
					if (tid) {
						peerQuestions.close(tid);
						shownIds.current.delete(r.id);
					}
					await s.refreshPeers();
					if (allow && res.peer) toast.add({ title: `Paired ${res.peer.name}` });
					else if (!allow && res.pausedUntil) toast.add({ title: "Network visibility paused for 10 minutes after 3 refusals." });
				} catch (e) {
					toast.add({ title: errText(e), type: "error" });
				}
			};
			const toastId = peerQuestions.add({
				timeout: 0,
				description: (
					<>
						<div className="flex items-start gap-3">
							<Link2Icon aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
							<div className="flex min-w-0 flex-1 flex-col gap-1">
								<ToastTitle className="wrap-anywhere">Pine {req.shortId} wants to pair</ToastTitle>
								<ToastDescription>Confirm only if the other computer shows these four digits:</ToastDescription>
							</div>
						</div>
						<p data-slot="peer-sas-code" className="text-center font-mono text-3xl font-semibold tracking-widest tabular-nums select-text">
							{req.code}
						</p>
						<div className="flex flex-wrap justify-end gap-2">
							<Button size="sm" variant="destructive" onClick={() => void answer(false, req)}>
								Refuse
							</Button>
							<AllowButtons key={req.id} onAllow={(trust) => void answer(true, req, trust)} />
						</div>
					</>
				),
			});
			shownIds.current.set(req.id, toastId);
		}
	}, [pending, s]);

	useEffect(() => {
		const current = new Set(outgoing.map((o) => o.peerId));
		for (const [peerId, entry] of shownOutgoing.current) {
			if (!current.has(peerId)) {
				peerQuestions.close(entry.toastId);
				shownOutgoing.current.delete(peerId);
			}
		}
		const cancel = async (peerId: string) => {
			try {
				await api.peersCancelNearby(peerId);
				const entry = shownOutgoing.current.get(peerId);
				if (entry) {
					peerQuestions.close(entry.toastId);
					shownOutgoing.current.delete(peerId);
				}
				await s.refreshPeers();
			} catch (e) {
				toast.add({ title: errText(e), type: "error" });
			}
		};
		for (const o of outgoing) {
			const existing = shownOutgoing.current.get(o.peerId);
			if (!existing) {
				const toastId = peerQuestions.add({
					timeout: 0,
					description: outgoingPairingDescription(o, () => void cancel(o.peerId)),
				});
				shownOutgoing.current.set(o.peerId, { toastId, code: o.code });
			} else if (existing.code !== o.code) {
				peerQuestions.update(existing.toastId, {
					description: outgoingPairingDescription(o, () => void cancel(o.peerId)),
				});
				shownOutgoing.current.set(o.peerId, { toastId: existing.toastId, code: o.code });
			}
		}
	}, [outgoing, s]);

	return (
		<ToastProvider toastManager={peerQuestions}>
			<PeerQuestionToasts />
		</ToastProvider>
	);
}
