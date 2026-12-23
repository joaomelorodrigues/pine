/** `list` with `item` before or after `target`; at its end where the target is not in it. */
export function placed(list: readonly string[], item: string, target: string, after: boolean): string[] {
	if (item === target) return [...list];
	const next = list.filter((x) => x !== item);
	const at = next.indexOf(target);
	next.splice(at < 0 ? next.length : at + (after ? 1 : 0), 0, item);
	return next;
}

/** `list` in the order of `ids`; what those do not name keeps its own order, ahead of the rest or after it. */
export function inOrder<T>(list: readonly T[], id: (x: T) => string, ids: readonly string[] | undefined, others: "first" | "last"): T[] {
	if (!ids?.length) return [...list];
	const at = new Map(ids.map((x, i) => [x, i]));
	const other = others === "first" ? -1 : ids.length;
	// The sort is stable: what has no place keeps the order it came in.
	return [...list].sort((a, b) => (at.get(id(a)) ?? other) - (at.get(id(b)) ?? other));
}
