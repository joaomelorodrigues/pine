// Global ADR 0005 LAN peer pairing confirmation toast (4-digit SAS code, 1-second inert Allow button).
// Mounted beside <DevicePairing /> in main.tsx so LAN pairing requests show wherever the owner is in the app.
import { Link2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { createToastManager, Toast, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastTitle, ToastViewport, toast, useToastManager } from "@/components/ui/toast";
import { api, type PeerLanRequest } from "./api.ts";
import { ALLOW_AFTER_MS } from "./DevicePairing.tsx";
import { store, useModel } from "./model.ts";
import { errText } from "./text.ts";

const peerQuestions = createToastManager();

function AllowButton({ onAllow, disabled = false }: { onAllow: () => void; disabled?: boolean }) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		const t = setTimeout(() => setReady(true), ALLOW_AFTER_MS);
		return () => clearTimeout(t);
	}, []);
	return (
		<Button size="sm" data-slot="peer-pairing-allow" disabled={!ready || disabled} onClick={onAllow}>
			Allow
		</Button>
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

export function PeerPairingToast() {
	const s = useModel(store);
	const shownIds = useRef(new Map<string, string>());
	const pending = s.peerLanRequests;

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
			const answer = async (allow: boolean, r: PeerLanRequest) => {
				try {
					const res = await api.peersAnswerNearby(r.id, allow);
					const tid = shownIds.current.get(r.id);
					if (tid) {
						peerQuestions.close(tid);
						shownIds.current.delete(r.id);
					}
					await s.refreshPeers();
					if (allow && res.peer) toast.add({ title: `Paired peer "${res.peer.name}"` });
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
								<ToastDescription>Allow only if the other Pine shows these four digits (joins sandboxed by default):</ToastDescription>
							</div>
						</div>
						<p data-slot="peer-sas-code" className="text-center font-mono text-3xl font-semibold tracking-widest tabular-nums select-text">
							{req.code}
						</p>
						<div className="flex justify-end gap-2">
							<Button size="sm" variant="destructive" onClick={() => void answer(false, req)}>
								Refuse
							</Button>
							<AllowButton key={req.id} onAllow={() => void answer(true, req)} />
						</div>
					</>
				),
			});
			shownIds.current.set(req.id, toastId);
		}
	}, [pending, s]);

	return (
		<ToastProvider toastManager={peerQuestions}>
			<PeerQuestionToasts />
		</ToastProvider>
	);
}
