// W3C Design Tokens Resolver Module 2025.10 (https://designtokens.org/tr/2025.10/resolver/)
// import/export for multi-context token sets and CSS mode overrides. Pure TypeScript with zero
// dependencies and no Node imports so both daemon/tests and the browser renderer can import it.

import {
	type DtcgDocument,
	type DtcgGroup,
	type DtcgToken,
	type ResolvedCssToken,
	type SkippedDtcgToken,
	exportDtcgTokens,
	importDtcgTokens,
} from "./design-tokens.ts";

export const DTCG_RESOLVER_VERSION = "2025.10" as const;
export const DTCG_RESOLVER_SCHEMA = "https://www.designtokens.org/schemas/2025.10/resolver.json";

export interface DtcgResolverRef {
	$ref: string;
	[key: string]: unknown;
}

export type DtcgResolverSource = DtcgDocument | DtcgResolverRef;

export interface DtcgResolverSet {
	description?: string;
	sources: DtcgResolverSource[];
	$extensions?: Record<string, unknown>;
}

export interface DtcgResolverInlineSet extends DtcgResolverSet {
	type: "set";
	name: string;
}

export interface DtcgResolverModifier {
	description?: string;
	contexts: Record<string, DtcgResolverSource[]>;
	default?: string;
	$extensions?: Record<string, unknown>;
}

export interface DtcgResolverInlineModifier extends DtcgResolverModifier {
	type: "modifier";
	name: string;
}

export type DtcgResolverOrderItem =
	| DtcgResolverRef
	| DtcgResolverInlineSet
	| DtcgResolverInlineModifier;

export interface DtcgResolverDocument {
	$schema?: string;
	version: "2025.10";
	name?: string;
	description?: string;
	sets?: Record<string, DtcgResolverSet>;
	modifiers?: Record<string, DtcgResolverModifier>;
	resolutionOrder: DtcgResolverOrderItem[];
	$defs?: Record<string, unknown>;
	$extensions?: Record<string, unknown>;
}

export interface ResolvedModeTokens {
	id: string;
	label: string;
	modifier: string;
	context: string;
	selector: string;
	tokens: ResolvedCssToken[];
}

export type ImportDtcgResolverResult =
	| {
			ok: true;
			defaultContext?: { modifier: string; context: string };
			base: ResolvedCssToken[];
			modes: ResolvedModeTokens[];
			skipped: SkippedDtcgToken[];
	  }
	| {
			ok: false;
			error: string;
			skipped?: SkippedDtcgToken[];
	  };

export interface ExportDtcgResolverMode {
	id: string;
	label?: string;
	tokens: ReadonlyArray<{ name: string; value: string }>;
}

export interface ExportDtcgResolverOptions {
	name?: string;
	description?: string;
	modifier?: string;
	defaultContext?: string;
	schema?: string | false;
}

// ---- Shared helpers ----------------------------------------------------------------------------

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const THEME_MODIFIER_NAMES = new Set(["theme", "mode", "color-scheme"]);
const CSS_VAR_NAME_RE = /^--[A-Za-z0-9_-]+$/;
const CSS_VAR_WRAP_RE = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/;
const DTCG_ALIAS_RE = /^\{\s*([^{}]+?)\s*\}$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

function deepClone<T>(val: T): T {
	if (Array.isArray(val)) return val.map((item) => deepClone(item)) as unknown as T;
	if (isPlainObject(val)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(val)) {
			if (!UNSAFE_KEYS.has(k)) out[k] = deepClone(v);
		}
		return out as T;
	}
	return val;
}

function escapePointerSegment(seg: string): string {
	return seg.replace(/~/g, "~0").replace(/\//g, "~1");
}

function parseJsonPointer(ref: string): string[] | undefined {
	const s = ref.trim();
	if (s === "#") return [];
	if (!s.startsWith("#/")) return undefined;
	return s
		.slice(2)
		.split("/")
		.map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function resolvePointerValue(root: Record<string, unknown>, segments: string[]): unknown {
	let cur: unknown = root;
	for (const seg of segments) {
		if (UNSAFE_KEYS.has(seg)) return undefined;
		if (Array.isArray(cur)) {
			if (!/^(?:0|[1-9][0-9]*)$/.test(seg)) return undefined;
			const idx = Number(seg);
			if (idx < 0 || idx >= cur.length) return undefined;
			cur = cur[idx];
		} else if (isPlainObject(cur)) {
			if (!hasOwn(cur, seg)) return undefined;
			cur = cur[seg];
		} else {
			return undefined;
		}
	}
	return cur;
}

/**
 * Shallowly applies sibling properties declared alongside `$ref` per Resolver 2025.10 §4.2.2
 * (objects and arrays are replaced, not merged).
 */
function applyRefOverrides(
	target: Record<string, unknown>,
	refObj: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(target)) {
		if (!UNSAFE_KEYS.has(k)) out[k] = v;
	}
	for (const [k, v] of Object.entries(refObj)) {
		if (k === "$ref" || UNSAFE_KEYS.has(k)) continue;
		out[k] = v;
	}
	return out;
}

function slugify(raw: string): string {
	const slug = raw
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "mode";
}

function humanizeLabel(raw: string): string {
	const words = raw
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[-_]+/g, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	if (!words.length) return "Mode";
	return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

function formatModeIdentity(
	modifier: string,
	context: string,
	usedIds: Set<string>,
): { id: string; label: string; selector: string } {
	const modSlug = slugify(modifier);
	const ctxSlug = slugify(context);
	const isTheme = THEME_MODIFIER_NAMES.has(modSlug);
	const selector = isTheme ? `[data-theme="${ctxSlug}"]` : `[data-${modSlug}="${ctxSlug}"]`;
	const rawId = isTheme
		? ctxSlug
		: ctxSlug.startsWith(`${modSlug}-`)
			? ctxSlug
			: `${modSlug}-${ctxSlug}`;
	let id = rawId;
	let suffix = 2;
	while (usedIds.has(id)) {
		id = `${rawId}-${suffix++}`;
	}
	usedIds.add(id);
	const ctxLabel = humanizeLabel(context);
	const label = isTheme ? ctxLabel : `${humanizeLabel(modifier)}: ${ctxLabel}`;
	return { id, label, selector };
}

// ---- Detection ---------------------------------------------------------------------------------

/**
 * Returns true if `input` looks like a W3C DTCG Resolver 2025.10 document rather than a plain
 * DTCG token file.
 */
export function isDtcgResolverDocument(input: unknown): boolean {
	if (!isPlainObject(input)) return false;
	if (!Array.isArray(input.resolutionOrder)) return false;
	return (
		typeof input.version === "string" ||
		isPlainObject(input.sets) ||
		isPlainObject(input.modifiers)
	);
}

// ---- Deep merge for DTCG token structures (Resolver §6.2) --------------------------------------

const isDtcgTokenNode = (v: unknown): v is Record<string, unknown> =>
	isPlainObject(v) && (hasOwn(v, "$value") || typeof v.$ref === "string");

const isDtcgGroupNode = (v: unknown): v is Record<string, unknown> =>
	isPlainObject(v) && !isDtcgTokenNode(v);

/**
 * Deep-merges a DTCG token document `source` into `target` in place (later declarations win).
 * Token `$value` objects are replaced wholesale (never partially merged) while preserving existing
 * token metadata (`$type`, `$extensions`, `$description`) when omitted on an override.
 */
function deepMergeDtcg(target: Record<string, unknown>, source: Record<string, unknown>): void {
	for (const [key, srcVal] of Object.entries(source)) {
		if (UNSAFE_KEYS.has(key)) continue;
		const dstVal = hasOwn(target, key) ? target[key] : undefined;

		if (isDtcgTokenNode(srcVal)) {
			if (isDtcgTokenNode(dstVal)) {
				const merged: Record<string, unknown> = deepClone(dstVal);
				if (hasOwn(srcVal, "$value")) delete merged.$ref;
				if (typeof srcVal.$ref === "string") delete merged.$value;
				for (const [tk, tv] of Object.entries(srcVal)) {
					if (!UNSAFE_KEYS.has(tk)) merged[tk] = deepClone(tv);
				}
				target[key] = merged;
			} else {
				target[key] = deepClone(srcVal);
			}
			continue;
		}

		if (isDtcgGroupNode(srcVal)) {
			if (isDtcgGroupNode(dstVal)) {
				deepMergeDtcg(dstVal, srcVal);
			} else {
				target[key] = deepClone(srcVal);
			}
			continue;
		}

		target[key] = deepClone(srcVal);
	}
}

// ---- Resolution engine -------------------------------------------------------------------------

interface NormalizedSet {
	kind: "set";
	name: string;
	sources: unknown[];
	sourceRef?: string;
}

interface NormalizedModifier {
	kind: "modifier";
	name: string;
	contexts: Record<string, unknown[]>;
	default?: string;
}

type NormalizedOrderStep = NormalizedSet | NormalizedModifier;

function addSkipped(
	skipped: SkippedDtcgToken[],
	seen: Set<string>,
	path: string,
	reason: string,
): void {
	const key = `${path}\0${reason}`;
	if (seen.has(key)) return;
	seen.add(key);
	skipped.push({ path, reason });
}

function isExternalRef(ref: string): boolean {
	const s = ref.trim();
	return s !== "#" && !s.startsWith("#/");
}

function parseModifierObject(
	obj: Record<string, unknown>,
	name: string,
): { ok: true; modifier: NormalizedModifier } | { ok: false; error: string } {
	if (!isPlainObject(obj.contexts)) {
		return { ok: false, error: `Modifier "${name}" is missing a "contexts" object.` };
	}
	const contextEntries = Object.entries(obj.contexts).filter(([k]) => !UNSAFE_KEYS.has(k));
	if (!contextEntries.length) {
		return { ok: false, error: `Modifier "${name}" must declare at least one context.` };
	}
	const contexts: Record<string, unknown[]> = {};
	for (const [ctxName, ctxSources] of contextEntries) {
		if (!Array.isArray(ctxSources)) {
			return {
				ok: false,
				error: `Modifier "${name}" context "${ctxName}" must be an array of sources.`,
			};
		}
		contexts[ctxName] = ctxSources;
	}
	let def: string | undefined;
	if (obj.default !== undefined) {
		if (typeof obj.default !== "string" || !hasOwn(contexts, obj.default)) {
			return {
				ok: false,
				error: `Modifier "${name}" default "${String(obj.default)}" does not match any declared context.`,
			};
		}
		def = obj.default;
	}
	return { ok: true, modifier: { kind: "modifier", name, contexts, default: def } };
}

function parseSetObject(
	obj: Record<string, unknown>,
	name: string,
	sourceRef?: string,
): { ok: true; set: NormalizedSet } | { ok: false; error: string } {
	if (!Array.isArray(obj.sources)) {
		return { ok: false, error: `Set "${name}" is missing a "sources" array.` };
	}
	return { ok: true, set: { kind: "set", name, sources: obj.sources, sourceRef } };
}

function parseResolutionOrder(
	root: Record<string, unknown>,
	skipped: SkippedDtcgToken[],
	seenSkipped: Set<string>,
): { ok: true; steps: NormalizedOrderStep[] } | { ok: false; error: string } {
	if (!Array.isArray(root.resolutionOrder)) {
		return { ok: false, error: 'Resolver document is missing a "resolutionOrder" array.' };
	}
	if (!root.resolutionOrder.length) {
		return { ok: false, error: 'Resolver "resolutionOrder" is empty.' };
	}

	const steps: NormalizedOrderStep[] = [];
	const inlineNames = new Set<string>();

	for (let i = 0; i < root.resolutionOrder.length; i++) {
		const raw = root.resolutionOrder[i];
		if (!isPlainObject(raw)) {
			return { ok: false, error: `resolutionOrder[${i}] must be an object.` };
		}

		if (typeof raw.$ref === "string") {
			const ref = raw.$ref.trim();
			if (isExternalRef(ref)) {
				addSkipped(
					skipped,
					seenSkipped,
					`resolutionOrder[${i}]`,
					`External $ref "${ref}" is not supported`,
				);
				continue;
			}
			const segments = parseJsonPointer(ref);
			if (!segments || !segments.length) {
				return { ok: false, error: `Invalid $ref "${ref}" in resolutionOrder[${i}].` };
			}
			if (segments[0] === "resolutionOrder") {
				return {
					ok: false,
					error: `Invalid $ref "${ref}" in resolutionOrder[${i}]: pointers into resolutionOrder are not allowed.`,
				};
			}
			const resolved = resolvePointerValue(root, segments);
			if (!isPlainObject(resolved)) {
				return { ok: false, error: `Unresolved $ref "${ref}" in resolutionOrder[${i}].` };
			}
			const mergedObj = applyRefOverrides(resolved, raw);
			const fallbackName = segments[segments.length - 1];
			const name =
				typeof mergedObj.name === "string" && mergedObj.name.trim()
					? mergedObj.name.trim()
					: fallbackName;

			if (segments[0] === "sets") {
				const parsed = parseSetObject(mergedObj, name, ref);
				if (!parsed.ok) return parsed;
				steps.push(parsed.set);
				continue;
			}
			if (segments[0] === "modifiers") {
				const parsed = parseModifierObject(mergedObj, name);
				if (!parsed.ok) return parsed;
				steps.push(parsed.modifier);
				continue;
			}
			if (Array.isArray(mergedObj.sources)) {
				const parsed = parseSetObject(mergedObj, name, ref);
				if (!parsed.ok) return parsed;
				steps.push(parsed.set);
				continue;
			}
			if (isPlainObject(mergedObj.contexts)) {
				const parsed = parseModifierObject(mergedObj, name);
				if (!parsed.ok) return parsed;
				steps.push(parsed.modifier);
				continue;
			}
			return {
				ok: false,
				error: `$ref "${ref}" in resolutionOrder[${i}] does not point to a valid set or modifier.`,
			};
		}

		// Inline set or modifier (Resolver §4.1.6.1)
		const type = raw.type;
		const name = typeof raw.name === "string" ? raw.name.trim() : "";
		if ((type !== "set" && type !== "modifier") || !name) {
			return {
				ok: false,
				error: `Inline resolutionOrder[${i}] must specify a valid "type" ("set" | "modifier") and "name".`,
			};
		}
		if (inlineNames.has(name)) {
			return {
				ok: false,
				error: `Duplicate inline name "${name}" in resolutionOrder.`,
			};
		}
		inlineNames.add(name);

		if (type === "set") {
			const parsed = parseSetObject(raw, name);
			if (!parsed.ok) return parsed;
			steps.push(parsed.set);
		} else {
			const parsed = parseModifierObject(raw, name);
			if (!parsed.ok) return parsed;
			steps.push(parsed.modifier);
		}
	}

	return { ok: true, steps };
}

function mergeSourcesInto(
	sources: unknown[],
	root: Record<string, unknown>,
	target: Record<string, unknown>,
	originPath: string,
	skipped: SkippedDtcgToken[],
	seenSkipped: Set<string>,
	visiting: Set<string>,
): { ok: true } | { ok: false; error: string } {
	for (let i = 0; i < sources.length; i++) {
		const src = sources[i];
		if (!isPlainObject(src)) {
			addSkipped(skipped, seenSkipped, `${originPath}[${i}]`, "Expected a token object or $ref");
			continue;
		}

		if (typeof src.$ref === "string") {
			const ref = src.$ref.trim();
			if (isExternalRef(ref)) {
				addSkipped(
					skipped,
					seenSkipped,
					`${originPath}[${i}]`,
					`External $ref "${ref}" is not supported`,
				);
				continue;
			}
			const segments = parseJsonPointer(ref);
			if (!segments || !segments.length) {
				return { ok: false, error: `Invalid $ref "${ref}" in ${originPath}[${i}].` };
			}
			if (segments[0] === "resolutionOrder") {
				return {
					ok: false,
					error: `Invalid $ref "${ref}" in ${originPath}[${i}]: pointers into resolutionOrder are not allowed.`,
				};
			}
			if (segments[0] === "modifiers") {
				return {
					ok: false,
					error: `Invalid $ref "${ref}" in ${originPath}[${i}]: sets and modifiers cannot reference a modifier.`,
				};
			}
			if (visiting.has(ref)) {
				return { ok: false, error: `Circular $ref detected at "${ref}".` };
			}
			const resolved = resolvePointerValue(root, segments);
			if (!isPlainObject(resolved)) {
				return { ok: false, error: `Unresolved $ref "${ref}" in ${originPath}[${i}].` };
			}
			const mergedObj = applyRefOverrides(resolved, src);

			// Reference to a named set (Resolver §4.1.5.1 Example 4) expands its sources array.
			const isSetTarget =
				segments[0] === "sets" ||
				(Array.isArray(mergedObj.sources) && !hasOwn(mergedObj, "$value"));
			if (isSetTarget) {
				if (!Array.isArray(mergedObj.sources)) {
					return { ok: false, error: `Referenced set "${ref}" is missing a "sources" array.` };
				}
				visiting.add(ref);
				const nested = mergeSourcesInto(
					mergedObj.sources,
					root,
					target,
					`set:${segments[segments.length - 1]}`,
					skipped,
					seenSkipped,
					visiting,
				);
				visiting.delete(ref);
				if (!nested.ok) return nested;
				continue;
			}

			// Reference to an inline token document (e.g. `#/$defs/...` per Resolver §7.2).
			deepMergeDtcg(target, mergedObj);
			continue;
		}

		deepMergeDtcg(target, src);
	}
	return { ok: true };
}

function evaluatePermutation(
	steps: NormalizedOrderStep[],
	root: Record<string, unknown>,
	selection: Record<string, string>,
	skipped: SkippedDtcgToken[],
	seenSkipped: Set<string>,
): { ok: true; doc: Record<string, unknown> } | { ok: false; error: string } {
	const merged: Record<string, unknown> = {};
	for (const step of steps) {
		if (step.kind === "set") {
			const visiting = step.sourceRef ? new Set<string>([step.sourceRef]) : new Set<string>();
			const res = mergeSourcesInto(
				step.sources,
				root,
				merged,
				`set:${step.name}`,
				skipped,
				seenSkipped,
				visiting,
			);
			if (!res.ok) return res;
		} else {
			const ctxName = selection[step.name];
			const sources = ctxName !== undefined ? step.contexts[ctxName] : undefined;
			if (!sources) continue;
			const res = mergeSourcesInto(
				sources,
				root,
				merged,
				`modifier:${step.name}.${ctxName}`,
				skipped,
				seenSkipped,
				new Set(),
			);
			if (!res.ok) return res;
		}
	}
	return { ok: true, doc: merged };
}

function pickBaseContext(modifier: NormalizedModifier): string {
	if (modifier.default !== undefined) return modifier.default;
	if (hasOwn(modifier.contexts, "light")) return "light";
	return Object.keys(modifier.contexts)[0];
}

function hasAnyDtcgLeaf(node: unknown): boolean {
	if (!isPlainObject(node)) return false;
	if (hasOwn(node, "$value") || typeof node.$ref === "string") return true;
	for (const [k, v] of Object.entries(node)) {
		if (k.startsWith("$") || UNSAFE_KEYS.has(k)) continue;
		if (hasAnyDtcgLeaf(v)) return true;
	}
	return false;
}

function mergeExistingLists(
	...lists: Array<ReadonlyArray<{ name: string; value: string }> | undefined>
): Array<{ name: string; value: string }> {
	const out: Array<{ name: string; value: string }> = [];
	const seen = new Set<string>();
	for (const list of lists) {
		if (!list) continue;
		for (const item of list) {
			const name = item.name.trim();
			if (!name || seen.has(name)) continue;
			seen.add(name);
			out.push({ name, value: item.value.trim() });
		}
	}
	return out;
}

/**
 * Parses a W3C DTCG Resolver 2025.10 JSON document (or JSON string), resolves its base context
 * tokens into `:root` CSS custom properties, and resolves every non-base modifier context into
 * minimal CSS override diffs keyed by `[data-theme="<slug>"]` or `[data-<modifier>="<slug>"]`.
 */
export function importDtcgResolver(
	input: string | Record<string, unknown>,
	existingBase?: ReadonlyArray<{ name: string; value: string }>,
	existingByMode?: Record<string, ReadonlyArray<{ name: string; value: string }>>,
): ImportDtcgResolverResult {
	let parsed: unknown;
	if (typeof input === "string") {
		try {
			parsed = JSON.parse(input);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			return { ok: false, error: `Invalid JSON: ${msg}` };
		}
	} else {
		parsed = input;
	}

	if (!isPlainObject(parsed)) {
		return { ok: false, error: "Expected a JSON object at the root of the resolver document." };
	}

	if (parsed.version !== undefined && parsed.version !== DTCG_RESOLVER_VERSION) {
		return {
			ok: false,
			error: `Unsupported resolver version "${String(parsed.version)}". Expected "${DTCG_RESOLVER_VERSION}".`,
		};
	}

	const skipped: SkippedDtcgToken[] = [];
	const seenSkipped = new Set<string>();

	const parsedOrder = parseResolutionOrder(parsed, skipped, seenSkipped);
	if (!parsedOrder.ok) {
		return { ok: false, error: parsedOrder.error, ...(skipped.length ? { skipped } : {}) };
	}

	const steps = parsedOrder.steps;
	const modifiers: NormalizedModifier[] = [];
	const baseSelection: Record<string, string> = {};
	for (const step of steps) {
		if (step.kind === "modifier") {
			modifiers.push(step);
			if (!hasOwn(baseSelection, step.name)) {
				baseSelection[step.name] = pickBaseContext(step);
			}
		}
	}

	const baseEval = evaluatePermutation(steps, parsed, baseSelection, skipped, seenSkipped);
	if (!baseEval.ok) {
		return { ok: false, error: baseEval.error, ...(skipped.length ? { skipped } : {}) };
	}

	let baseTokens: ResolvedCssToken[] = [];
	if (hasAnyDtcgLeaf(baseEval.doc)) {
		const baseImported = importDtcgTokens(baseEval.doc, existingBase ?? []);
		if (!baseImported.ok) {
			for (const s of baseImported.skipped ?? []) addSkipped(skipped, seenSkipped, s.path, s.reason);
			return { ok: false, error: baseImported.error, ...(skipped.length ? { skipped } : {}) };
		}
		baseTokens = baseImported.tokens;
		for (const s of baseImported.skipped) addSkipped(skipped, seenSkipped, s.path, s.reason);
	}

	const baseValueByName = new Map<string, string>();
	for (const tok of baseTokens) baseValueByName.set(tok.name, tok.value);

	const modes: ResolvedModeTokens[] = [];
	const usedModeIds = new Set<string>();
	const processedModifiers = new Set<string>();

	for (const mod of modifiers) {
		if (processedModifiers.has(mod.name)) continue;
		processedModifiers.add(mod.name);

		const baseCtx = baseSelection[mod.name];
		const modSlug = slugify(mod.name);
		for (const ctxName of Object.keys(mod.contexts)) {
			if (ctxName === baseCtx) continue;

			const { id, label, selector } = formatModeIdentity(mod.name, ctxName, usedModeIds);
			const selection = { ...baseSelection, [mod.name]: ctxName };
			const modeEval = evaluatePermutation(steps, parsed, selection, skipped, seenSkipped);
			if (!modeEval.ok) {
				return { ok: false, error: modeEval.error, ...(skipped.length ? { skipped } : {}) };
			}

			let diffTokens: ResolvedCssToken[] = [];
			if (hasAnyDtcgLeaf(modeEval.doc)) {
				const ctxSlug = slugify(ctxName);
				const modeExisting = mergeExistingLists(
					existingByMode?.[id],
					existingByMode?.[ctxSlug],
					existingByMode?.[ctxName],
					existingByMode?.[`${modSlug}-${ctxSlug}`],
					existingBase,
					baseTokens,
				);
				const modeImported = importDtcgTokens(modeEval.doc, modeExisting);
				if (!modeImported.ok) {
					for (const s of modeImported.skipped ?? []) {
						addSkipped(skipped, seenSkipped, `${mod.name}.${ctxName}:${s.path}`, s.reason);
					}
					return { ok: false, error: modeImported.error, ...(skipped.length ? { skipped } : {}) };
				}
				for (const s of modeImported.skipped) {
					addSkipped(skipped, seenSkipped, `${mod.name}.${ctxName}:${s.path}`, s.reason);
				}
				diffTokens = modeImported.tokens.filter(
					(tok) => !baseValueByName.has(tok.name) || baseValueByName.get(tok.name) !== tok.value,
				);
			}

			modes.push({
				id,
				label,
				modifier: mod.name,
				context: ctxName,
				selector,
				tokens: diffTokens,
			});
		}
	}

	if (!baseTokens.length && modes.every((m) => !m.tokens.length)) {
		const detail = skipped.length ? ` (${skipped[0].path}: ${skipped[0].reason})` : "";
		return {
			ok: false,
			error: `No inline W3C DTCG tokens found in this resolver document${detail}.`,
			...(skipped.length ? { skipped } : {}),
		};
	}

	const firstMod = modifiers[0];
	const defaultContext = firstMod
		? { modifier: firstMod.name, context: baseSelection[firstMod.name] }
		: undefined;

	return {
		ok: true,
		...(defaultContext ? { defaultContext } : {}),
		base: baseTokens,
		modes,
		skipped,
	};
}

// ---- Export: CSS base + mode overrides -> W3C DTCG Resolver 2025.10 ----------------------------

function deduplicateCssTokens(
	tokens: ReadonlyArray<{ name: string; value: string }>,
): Array<{ name: string; value: string }> {
	const out: Array<{ name: string; value: string }> = [];
	const seen = new Set<string>();
	for (const tok of tokens) {
		const name = tok.name.trim();
		const value = tok.value.trim();
		if (!CSS_VAR_NAME_RE.test(name) || !value || seen.has(name)) continue;
		seen.add(name);
		out.push({ name, value });
	}
	return out;
}

function readExportedCssVar(token: DtcgToken): string | undefined {
	const web = token.$extensions?.["com.figma.codeSyntax"]?.WEB;
	if (typeof web !== "string") return undefined;
	return CSS_VAR_WRAP_RE.exec(web.trim())?.[1];
}

interface ExportedPlacement {
	groupKey: string;
	key: string;
	token: DtcgToken;
}

function indexExportedDoc(doc: DtcgDocument): {
	byVar: Map<string, ExportedPlacement>;
	byDotPath: Map<string, string>;
	usedKeysByGroup: Map<string, Set<string>>;
} {
	const byVar = new Map<string, ExportedPlacement>();
	const byDotPath = new Map<string, string>();
	const usedKeysByGroup = new Map<string, Set<string>>();

	for (const [groupKey, groupVal] of Object.entries(doc)) {
		if (groupKey.startsWith("$") || !isPlainObject(groupVal)) continue;
		const usedKeys = new Set<string>();
		usedKeysByGroup.set(groupKey, usedKeys);
		for (const [key, tokVal] of Object.entries(groupVal)) {
			if (key.startsWith("$") || !isPlainObject(tokVal) || !hasOwn(tokVal, "$value")) continue;
			usedKeys.add(key);
			const tok = tokVal as unknown as DtcgToken;
			const cssVar = readExportedCssVar(tok);
			if (!cssVar) continue;
			byVar.set(cssVar, { groupKey, key, token: tok });
			byDotPath.set(`${groupKey}.${key}`, cssVar);
		}
	}
	return { byVar, byDotPath, usedKeysByGroup };
}

function buildModeOverrideDocument(
	baseList: ReadonlyArray<{ name: string; value: string }>,
	baseMap: Map<string, string>,
	baseIndex: ReturnType<typeof indexExportedDoc>,
	modeTokens: ReadonlyArray<{ name: string; value: string }>,
): DtcgDocument | undefined {
	const deduped = deduplicateCssTokens(modeTokens);
	const overrides = deduped.filter((t) => baseMap.get(t.name) !== t.value);
	if (!overrides.length) return undefined;

	const overrideMap = new Map<string, string>();
	for (const tok of overrides) overrideMap.set(tok.name, tok.value);

	// Export merged token set so `var(--base-token)` aliases in a mode resolve cleanly to DTCG
	// `{group.key}` references targeting base tokens.
	const mergedList: Array<{ name: string; value: string }> = [];
	for (const tok of baseList) {
		mergedList.push({ name: tok.name, value: overrideMap.get(tok.name) ?? tok.value });
	}
	for (const tok of overrides) {
		if (!baseMap.has(tok.name)) mergedList.push(tok);
	}

	const mergedDoc = exportDtcgTokens(mergedList);
	const mergedIndex = indexExportedDoc(mergedDoc);

	// Keep every base token at its exact base `(groupKey, key)` path so deep-merge always
	// overrides in place without creating duplicate CSS variables.
	const finalPathByVar = new Map<string, { groupKey: string; key: string }>();
	const reservedByGroup = new Map<string, Set<string>>();
	for (const [groupKey, keys] of baseIndex.usedKeysByGroup) {
		reservedByGroup.set(groupKey, new Set(keys));
	}
	for (const [cssVar, slot] of baseIndex.byVar) {
		finalPathByVar.set(cssVar, { groupKey: slot.groupKey, key: slot.key });
	}

	const ensureReserved = (groupKey: string): Set<string> => {
		let set = reservedByGroup.get(groupKey);
		if (!set) {
			set = new Set<string>();
			reservedByGroup.set(groupKey, set);
		}
		return set;
	};

	for (const tok of overrides) {
		if (finalPathByVar.has(tok.name)) continue;
		const slot = mergedIndex.byVar.get(tok.name);
		if (!slot) continue;
		const reserved = ensureReserved(slot.groupKey);
		let key = slot.key;
		let n = 2;
		while (reserved.has(key)) {
			key = `${slot.key}-${n++}`;
		}
		reserved.add(key);
		finalPathByVar.set(tok.name, { groupKey: slot.groupKey, key });
	}

	const modeDoc: DtcgDocument = {};
	for (const tok of overrides) {
		const mergedSlot = mergedIndex.byVar.get(tok.name);
		const target = finalPathByVar.get(tok.name);
		if (!mergedSlot || !target) continue;

		const cloned = deepClone(mergedSlot.token);
		if (typeof cloned.$value === "string") {
			const aliasMatch = DTCG_ALIAS_RE.exec(cloned.$value);
			if (aliasMatch) {
				const targetVar = mergedIndex.byDotPath.get(aliasMatch[1].trim());
				const remapped = targetVar ? finalPathByVar.get(targetVar) : undefined;
				if (remapped) {
					cloned.$value = `{${remapped.groupKey}.${remapped.key}}`;
				}
			}
		}

		let group = modeDoc[target.groupKey] as DtcgGroup | undefined;
		if (!group) {
			group = {};
			modeDoc[target.groupKey] = group;
		}
		group[target.key] = cloned;
	}

	return modeDoc;
}

/**
 * Exports base CSS custom properties and mode override sets into a spec-compliant W3C DTCG
 * Resolver Module 2025.10 document (`version: "2025.10"`, `sets.base`, `modifiers.theme`,
 * `resolutionOrder`).
 */
export function exportDtcgResolver(
	baseTokens: ReadonlyArray<{ name: string; value: string }>,
	modes: ReadonlyArray<ExportDtcgResolverMode>,
	options?: ExportDtcgResolverOptions,
): DtcgResolverDocument {
	const baseList = deduplicateCssTokens(baseTokens);
	const baseMap = new Map<string, string>();
	for (const tok of baseList) baseMap.set(tok.name, tok.value);

	const baseDoc = exportDtcgTokens(baseList);
	const baseIndex = indexExportedDoc(baseDoc);

	const modifierName = options?.modifier?.trim() || "theme";
	const defaultContext = options?.defaultContext?.trim() || "default";

	const doc: DtcgResolverDocument = {
		...(options?.schema === false
			? {}
			: { $schema: options?.schema ?? DTCG_RESOLVER_SCHEMA }),
		version: DTCG_RESOLVER_VERSION,
		...(options?.name ? { name: options.name } : {}),
		...(options?.description ? { description: options.description } : {}),
		sets: {
			base: {
				sources: baseList.length ? [baseDoc] : [],
			},
		},
		resolutionOrder: [{ $ref: "#/sets/base" }],
	};

	if (modes.length > 0) {
		const contexts: Record<string, DtcgResolverSource[]> = {
			[defaultContext]: [],
		};

		for (const mode of modes) {
			const rawKey = mode.id.trim() || slugify(mode.label ?? "");
			let ctxKey = rawKey || "mode";
			let n = 2;
			while (hasOwn(contexts, ctxKey)) {
				ctxKey = `${rawKey || "mode"}-${n++}`;
			}
			const overrideDoc = buildModeOverrideDocument(baseList, baseMap, baseIndex, mode.tokens);
			contexts[ctxKey] = overrideDoc ? [overrideDoc] : [];
		}

		doc.modifiers = {
			[modifierName]: {
				contexts,
				default: defaultContext,
			},
		};
		doc.resolutionOrder.push({
			$ref: `#/modifiers/${escapePointerSegment(modifierName)}`,
		});
	}

	return doc;
}

export function serializeDtcgResolver(
	baseTokens: ReadonlyArray<{ name: string; value: string }>,
	modes: ReadonlyArray<ExportDtcgResolverMode>,
	options?: ExportDtcgResolverOptions,
): string {
	return `${JSON.stringify(exportDtcgResolver(baseTokens, modes, options), null, 2)}\n`;
}
