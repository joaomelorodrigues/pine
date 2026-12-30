// Pure model + reasoning effort picker logic shared by ModelEffortPicker and its unit tests.
import { computerName } from "./peer-names.ts";
import { narrow } from "./text.ts";

/** Short labels for the 7-step ToggleGroup so every level fits cleanly on one line. */
export const EFFORT_SHORT: Record<string, string> = {
	off: "off",
	minimal: "min",
	low: "low",
	medium: "med",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

export interface ModelEntry {
	value: string;
	label: string;
	provider: string;
	about: string;
	words: string;
}

export interface ModelGroup {
	provider: string;
	items: ModelEntry[];
}

export type ModelAvailability = "usable" | "hidden" | "signed-out";

export interface ProviderVisibility {
	id: string;
	signedIn: boolean;
	hidden?: boolean;
}

export interface PickerModelEntry extends ModelEntry {
	status: ModelAvailability;
}

export interface PickerModelGroup {
	provider: string;
	status: ModelAvailability;
	items: PickerModelEntry[];
}

const splitModel = (m: string): { provider: string; label: string } => {
	const slash = m.indexOf("/");
	return slash > 0 ? { provider: m.slice(0, slash), label: m.slice(slash + 1) } : { provider: "Models", label: m };
};

/** How a provider is headed in the picker: models of a paired computer (`peer-<name>`) say whose they are. */
export const providerHeading = (provider: string): string => (provider.startsWith("peer-") ? `Shared by ${computerName(provider.slice(5))}` : provider);

/** Split `provider/model` ids, filter with `narrow()`, and group by provider in original order. */
export function groupModels(models: readonly string[], query: string): ModelGroup[] {
	const entries: ModelEntry[] = models.map((m) => {
		const { provider, label } = splitModel(m);
		return { value: m, label, provider, about: provider, words: m };
	});
	const matched = narrow(query, entries);
	const byProvider = new Map<string, ModelEntry[]>();
	for (const entry of matched) {
		const bucket = byProvider.get(entry.provider);
		if (bucket) bucket.push(entry);
		else byProvider.set(entry.provider, [entry]);
	}
	return [...byProvider.entries()].map(([provider, items]) => ({ provider, items }));
}

/**
 * Group models for the picker, preserving an in-use hidden or signed-out model (flagged) and
 * optionally revealing all catalog providers when `showAll` is enabled.
 */
export function groupPickerModels(opts: {
	models: readonly string[];
	allModels?: readonly string[];
	providers?: readonly ProviderVisibility[];
	hiddenModels?: readonly string[];
	showAll?: boolean;
	current?: string;
	modelProblem?: string;
	query: string;
}): PickerModelGroup[] {
	const usable = new Set(opts.models);
	const hiddenModels = new Set(opts.hiddenModels ?? []);
	const byProvider = new Map((opts.providers ?? []).map((p) => [p.id, p]));
	const statusOf = (ref: string, provider: string): ModelAvailability => {
		if (usable.has(ref)) return "usable";
		const p = byProvider.get(provider);
		if (p?.hidden || hiddenModels.has(ref)) return "hidden";
		if (p && !p.signedIn) return "signed-out";
		if (opts.current === ref && opts.modelProblem && /\bhidden\b/i.test(opts.modelProblem)) return "hidden";
		return "signed-out";
	};

	const seen = new Set<string>();
	const refs: string[] = [];
	const push = (ref: string) => {
		if (!ref || seen.has(ref)) return;
		seen.add(ref);
		refs.push(ref);
	};
	// Keep the currently assigned model visible even when its provider is hidden or signed out.
	if (opts.current && !usable.has(opts.current)) push(opts.current);
	for (const m of opts.models) push(m);
	if (opts.showAll && opts.allModels) {
		for (const m of opts.allModels) push(m);
	}

	const entries: PickerModelEntry[] = refs.map((m) => {
		const { provider, label } = splitModel(m);
		const status = statusOf(m, provider);
		return { value: m, label, provider, about: provider, words: m, status };
	});
	const matched = narrow(opts.query, entries);
	const groups = new Map<string, PickerModelGroup>();
	for (const entry of matched) {
		const existing = groups.get(entry.provider);
		if (existing) {
			existing.items.push(entry);
			if (entry.status === "usable") existing.status = "usable";
		} else {
			groups.set(entry.provider, { provider: entry.provider, status: entry.status, items: [entry] });
		}
	}
	const rank = (g: PickerModelGroup) => {
		if (opts.current && g.items.some((i) => i.value === opts.current && i.status !== "usable")) return 0;
		return g.status === "usable" ? 1 : g.status === "hidden" ? 2 : 3;
	};
	return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

/** Decide what `setSessionModel` call a model pick translates to (`null` clears an override back to the agent default). */
export function resolveModelPick(picked: string, current?: string, defaultModel?: string, modelOverride?: boolean): { changed: boolean; next: string | null } {
	if (picked === current) return { changed: false, next: null };
	return { changed: true, next: picked === defaultModel && modelOverride ? null : picked };
}

/** Decide what `setReasoning` call an effort toggle translates to (`null` clears an override back to the agent default). */
export function resolveThinkingPick(picked: string | undefined, current: string, defaultThinking?: string, thinkingOverride?: boolean): { changed: boolean; next: string | null } {
	if (!picked || picked === current) return { changed: false, next: null };
	return { changed: true, next: picked === defaultThinking && thinkingOverride ? null : picked };
}
