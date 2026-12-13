import { useDebounceValue } from "usehooks-ts";
import { api } from "../api.ts";
import { errText } from "../text.ts";
import { useLoad } from "../use-load.ts";

/** Undo table escapes without treating identifiers like mcp__web__search as Markdown. */
export const manualLiteral = (text: string) => text.replaceAll("\\|", "|");

/** Only the current query's results can take focus in Manual or the palette. */
export function useManualSearch(term: string, delay: number) {
	const [lookup] = useDebounceValue(term, delay);
	const { data, loading, reload } = useLoad(async () => {
		if (!lookup) return;
		try {
			const list = await api.manualSearch(lookup);
			return { q: lookup, hits: list.map((h) => ({ ...h, title: manualLiteral(h.title) })) };
		} catch (e) {
			return { q: lookup, error: errText(e) };
		}
	}, [lookup]);
	const current = !loading && data?.q === term ? data : undefined;
	return { hits: current?.hits, error: current?.error, loading: !!term && !current, retry: reload };
}
