import { useEffect, useState } from "react";
import { api, type ManualHit } from "../api.ts";

/** Keep the last results while typing, with their query so Enter never opens a stale match. */
export function useManualSearch(query: string, delay: number) {
	const q = query.trim();
	const [hits, setHits] = useState<{ q: string; list: ManualHit[] }>();
	useEffect(() => {
		if (!q) return setHits(undefined);
		let live = true;
		const timer = setTimeout(async () => {
			const list = await api.manualSearch(q).catch(() => []);
			if (live) setHits({ q, list });
		}, delay);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [q, delay]);
	return hits;
}
