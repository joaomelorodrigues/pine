// Shared live presence bar (`working…` + `typing…`) and debounced typing-status relay
// used by both host shared chats (`Composer`) and guest rooms (`LiveShareComposer`).
import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { Pulse } from "@/components/pulse";

const TYPING_IDLE_MS = 3200;

export interface RoomTyper {
	who: string;
	grantId?: string;
}

export interface RoomWorkingAgent {
	agent: string;
	grantId?: string;
	ownerName?: string;
}

/** Relays local typing activity with a 3.2 s idle auto-clear and cleanup on disable/unmount. */
export function useTypingRelay({
	enabled,
	targetKey,
	draft,
	send,
}: {
	enabled: boolean;
	targetKey: string;
	draft: string;
	send: (typing: boolean) => void;
}): { clearTyping: () => void } {
	const idleTimer = useRef<number | undefined>(undefined);
	const wasTyping = useRef(false);
	const sendRef = useRef(send);
	sendRef.current = send;

	const clearTyping = useCallback(() => {
		if (idleTimer.current !== undefined) {
			window.clearTimeout(idleTimer.current);
			idleTimer.current = undefined;
		}
		if (wasTyping.current) {
			wasTyping.current = false;
			sendRef.current(false);
		}
	}, []);

	useEffect(() => {
		if (!enabled) {
			clearTyping();
			return;
		}
		if (idleTimer.current !== undefined) {
			window.clearTimeout(idleTimer.current);
			idleTimer.current = undefined;
		}
		if (draft.trim()) {
			wasTyping.current = true;
			sendRef.current(true);
			idleTimer.current = window.setTimeout(() => {
				idleTimer.current = undefined;
				wasTyping.current = false;
				sendRef.current(false);
			}, TYPING_IDLE_MS);
		} else if (wasTyping.current) {
			wasTyping.current = false;
			sendRef.current(false);
		}
		return () => {
			if (idleTimer.current !== undefined) {
				window.clearTimeout(idleTimer.current);
				idleTimer.current = undefined;
			}
		};
	}, [enabled, targetKey, draft, clearTyping]);

	useEffect(() => () => clearTyping(), [targetKey, clearTyping]);

	return { clearTyping };
}

/** Renders live `working…` agents, optional extra status items (e.g. A2A tasks), and `typing…` peers. */
export function RoomPresenceBar({
	typers,
	working,
	extra,
}: {
	typers: readonly RoomTyper[];
	working: readonly RoomWorkingAgent[];
	extra?: ReactNode;
}) {
	if (!typers.length && !working.length && !extra) return null;
	const typingLabel =
		typers.length === 1
			? `${typers[0].who} is typing…`
			: typers.length > 1
				? `${typers.map((t) => t.who).join(", ")} are typing…`
				: undefined;
	return (
		<div
			data-slot="room-presence"
			className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
		>
			{working.map((w) => (
				<span key={`${w.grantId ?? "host"}:${w.agent}`} className="inline-flex items-center gap-1.5">
					<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
						<Pulse className="size-1.5" />
					</span>
					<span>
						<span className="font-medium text-foreground/85">{w.agent}</span>
						{w.ownerName ? ` (${w.ownerName})` : ""} is working…
					</span>
				</span>
			))}
			{extra}
			{typingLabel ? (
				<span className="inline-flex items-center gap-1.5">
					<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
						<span className="size-1.5 animate-pulse rounded-full bg-info" />
					</span>
					<span>{typingLabel}</span>
				</span>
			) : null}
		</div>
	);
}
