import { useDebounceValue } from "usehooks-ts";
import { ApiError, api, type TaskSearchHit } from "../api.ts";
import { useLoad } from "../use-load.ts";

/**
 * Full-text conversation search via the daemon's SQLite FTS5 index (`GET /tasks/search`).
 * Returns `unsupported: true` when connected to an older daemon without the route so callers
 * seamlessly fall back to local in-memory search.
 */
export function useTaskSearch(term: string, delay = 120, limit = 30) {
	const [lookup] = useDebounceValue(term, delay);
	const { data, loading } = useLoad(async () => {
		if (lookup.length < 2) return undefined;
		try {
			const hits = await api.searchTasks(lookup, { limit });
			return { q: lookup, hits, unsupported: false };
		} catch (e) {
			if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return { q: lookup, hits: [] as TaskSearchHit[], unsupported: true };
			return { q: lookup, hits: [] as TaskSearchHit[], unsupported: true };
		}
	}, [lookup, limit]);
	const current = !loading && data?.q === term ? data : undefined;
	return {
		hits: current?.hits,
		unsupported: current?.unsupported ?? false,
		loading: term.length >= 2 && !current,
	};
}
