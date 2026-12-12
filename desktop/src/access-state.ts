import { useEffect, useRef, useState } from "react";
import { type AccessState, bridge } from "./bridge.ts";

/** Whether an answer of the bridge is a state of browser access (Storybook's stand-in answers every call with a function). */
export const isState = (s: unknown): s is AccessState => typeof s === "object" && s !== null && Array.isArray((s as AccessState).devices);

/**
 * Browser access as the app tells it: read once, then every state it pushes. A call's answer was read
 * when the call was made, and arrives after any state the app pushed meanwhile: it is taken only when
 * no push came while the call was out. Otherwise a late answer would show a state that has passed
 * ("cannot reach the service" after "waiting") until something changed again.
 */
export function useAccessState(options: { on?: boolean; told?: (s: AccessState) => void; failed?: (e: unknown) => void } = {}) {
	const { on = true } = options;
	const [state, setState] = useState<AccessState>();
	const revision = useRef(0);
	const latest = useRef(options);
	latest.current = options;

	/** Takes the state a call answered with, unless the app pushed a newer one while it was out. */
	const answered = async (call: Promise<AccessState> | AccessState | undefined) => {
		const request = ++revision.current;
		const s = await call;
		if (revision.current === request && isState(s)) setState(s);
	};

	useEffect(() => {
		if (!on) return;
		const stop = bridge.onAccess?.((s: AccessState) => {
			revision.current++;
			setState(s);
			latest.current.told?.(s);
		});
		const initial = answered(bridge.access?.());
		const request = revision.current;
		initial.catch((e: unknown) => {
			if (revision.current === request) latest.current.failed?.(e);
		});
		return () => {
			revision.current++;
			if (typeof stop === "function") stop();
		};
	}, [on]);

	return [state, answered] as const;
}
