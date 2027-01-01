// Back/forward navigation history for the desktop, web and mobile shared renderer.
// Pure state machine with no DOM or store dependencies.
import { macKeys, platform } from "./text.ts";

export type NavEntry =
	| { kind: "chat"; agent: string; session: string }
	| { kind: "task"; task: number }
	| { kind: "events" }
	| { kind: "settings"; section?: string; agent?: string }
	| { kind: "manual" }
	| { kind: "files" }
	| { kind: "view" };

export interface NavHistoryItem {
	index: number;
	entry: NavEntry;
}

const MAX_HISTORY = 50;

export function navEntryKey(entry: NavEntry): string {
	switch (entry.kind) {
		case "chat":
			return `chat:${entry.agent}:${entry.session}`;
		case "task":
			return `task:${entry.task}`;
		case "settings":
			return `settings:${entry.section ?? ""}:${entry.agent ?? ""}`;
		default:
			return entry.kind;
	}
}

export function sameNavEntry(a: NavEntry, b: NavEntry): boolean {
	return navEntryKey(a) === navEntryKey(b);
}

/** Platform-native shortcut label for Back/Forward navigation (`⌘[`/`⌘]` on Mac/iOS, `Alt+←`/`Alt+→` elsewhere). */
export function navShortcut(dir: "back" | "forward", p = platform()): string {
	if (macKeys(p)) return dir === "back" ? "⌘[" : "⌘]";
	return dir === "back" ? "Alt+←" : "Alt+→";
}

export class NavHistory {
	private entries: NavEntry[] = [];
	private index = -1;

	get length(): number {
		return this.entries.length;
	}

	current(): NavEntry | undefined {
		return this.index >= 0 ? this.entries[this.index] : undefined;
	}

	/** Replace the stack with a single entry (used when restoring a window's initial tab). */
	reset(entry?: NavEntry): void {
		this.entries = entry ? [entry] : [];
		this.index = entry ? 0 : -1;
	}

	clear(): void {
		this.entries = [];
		this.index = -1;
	}

	/** Record a newly activated destination, truncating any forward stack and skipping consecutive duplicates. */
	push(entry: NavEntry): void {
		if (this.index >= 0 && sameNavEntry(this.entries[this.index], entry)) return;
		this.entries.length = this.index + 1;
		this.entries.push(entry);
		if (this.entries.length > MAX_HISTORY) {
			const drop = this.entries.length - MAX_HISTORY;
			this.entries.splice(0, drop);
		}
		this.index = this.entries.length - 1;
	}

	/** Whether at least one valid destination distinct from the current one exists in `dir` (-1 back, +1 forward). */
	canStep(dir: -1 | 1, accept: (entry: NavEntry) => boolean = () => true): boolean {
		const cur = this.current();
		for (let i = this.index + dir; i >= 0 && i < this.entries.length; i += dir) {
			const e = this.entries[i];
			if ((!cur || !sameNavEntry(e, cur)) && accept(e)) return true;
		}
		return false;
	}

	/** Valid destinations in `dir` (-1 back, +1 forward), closest first, skipping invalid entries and adjacent duplicates. */
	list(dir: -1 | 1, accept: (entry: NavEntry) => boolean = () => true): NavHistoryItem[] {
		const out: NavHistoryItem[] = [];
		let prev = this.current();
		for (let i = this.index + dir; i >= 0 && i < this.entries.length; i += dir) {
			const e = this.entries[i];
			if (!accept(e)) continue;
			if (prev && sameNavEntry(e, prev)) continue;
			out.push({ index: i, entry: e });
			prev = e;
		}
		return out;
	}

	/**
	 * Jump directly to `targetIndex` (as returned by `list()`), pruning any invalid entries encountered along the way
	 * while preserving valid intermediate entries so the opposite direction still reaches them.
	 */
	jumpTo(targetIndex: number, accept: (entry: NavEntry) => boolean = () => true): NavEntry | undefined {
		if (targetIndex < 0 || targetIndex >= this.entries.length || targetIndex === this.index) return undefined;
		if (!accept(this.entries[targetIndex])) {
			this.entries.splice(targetIndex, 1);
			if (targetIndex < this.index) this.index--;
			this.collapseAdjacent();
			return undefined;
		}
		const lo = Math.min(this.index, targetIndex) + 1;
		const hi = Math.max(this.index, targetIndex);
		let next = targetIndex;
		for (let i = hi - 1; i >= lo; i--) {
			if (!accept(this.entries[i])) {
				this.entries.splice(i, 1);
				if (i < next) next--;
			}
		}
		this.index = next;
		this.collapseAdjacent();
		return this.entries[this.index];
	}

	/**
	 * Move the cursor back to the nearest entry at or before the current position matching `accept`,
	 * without pruning intermediate entries. Returns the matched entry, or `undefined` leaving the cursor unchanged.
	 */
	rewindTo(accept: (entry: NavEntry) => boolean): NavEntry | undefined {
		for (let i = this.index; i >= 0; i--) {
			const e = this.entries[i];
			if (accept(e)) {
				this.index = i;
				return e;
			}
		}
		return undefined;
	}

	/**
	 * Move one valid step in `dir` (-1 back, +1 forward), pruning any invalid or redundant entries skipped along the way.
	 * Returns the target entry, or `undefined` when nothing valid remains in that direction.
	 */
	step(dir: -1 | 1, accept: (entry: NavEntry) => boolean = () => true): NavEntry | undefined {
		const cur = this.current();
		let target = -1;
		for (let i = this.index + dir; i >= 0 && i < this.entries.length; i += dir) {
			const e = this.entries[i];
			if ((!cur || !sameNavEntry(e, cur)) && accept(e)) {
				target = i;
				break;
			}
		}
		if (target < 0) {
			// Prune the dead entries scanned in `dir` so stale targets do not linger.
			if (dir === -1 && this.index > 0) {
				this.entries.splice(0, this.index);
				this.index = 0;
			} else if (dir === 1 && this.index >= 0 && this.index < this.entries.length - 1) {
				this.entries.length = this.index + 1;
			}
			return undefined;
		}
		// Drop any invalid entries strictly between the previous index and `target`.
		const lo = Math.min(this.index, target) + 1;
		const hi = Math.max(this.index, target);
		if (hi > lo) {
			const dropped = hi - lo;
			this.entries.splice(lo, dropped);
			if (target > this.index) target -= dropped;
		}
		this.index = target;
		this.collapseAdjacent();
		return this.entries[this.index];
	}

	renameSession(agent: string, from: string, to: string): void {
		this.replaceChat(agent, from, agent, to);
	}

	replaceChat(fromAgent: string, fromSession: string, toAgent: string, toSession: string): void {
		if (fromAgent === toAgent && fromSession === toSession) return;
		let changed = false;
		for (let i = 0; i < this.entries.length; i++) {
			const e = this.entries[i];
			if (e.kind === "chat" && e.agent === fromAgent && e.session === fromSession) {
				this.entries[i] = { kind: "chat", agent: toAgent, session: toSession };
				changed = true;
			}
		}
		if (changed) this.collapseAdjacent();
	}

	renameAgent(from: string, to: string): void {
		if (from === to) return;
		let changed = false;
		for (let i = 0; i < this.entries.length; i++) {
			const e = this.entries[i];
			if (e.kind === "chat" && e.agent === from) {
				this.entries[i] = { kind: "chat", agent: to, session: e.session };
				changed = true;
			} else if (e.kind === "settings" && e.agent === from) {
				this.entries[i] = { kind: "settings", section: e.section, agent: to };
				changed = true;
			}
		}
		if (changed) this.collapseAdjacent();
	}

	removeSession(agent: string, session: string): void {
		this.removeWhere((e) => e.kind === "chat" && e.agent === agent && e.session === session);
	}

	removeAgent(agent: string): void {
		this.removeWhere((e) => (e.kind === "chat" || e.kind === "settings") && e.agent === agent);
	}

	removeTask(task: number): void {
		this.removeWhere((e) => e.kind === "task" && e.task === task);
	}

	private removeWhere(pred: (entry: NavEntry) => boolean): void {
		let nextIndex = this.index;
		const kept: NavEntry[] = [];
		for (let i = 0; i < this.entries.length; i++) {
			const e = this.entries[i];
			if (!pred(e)) {
				kept.push(e);
				continue;
			}
			if (i < this.index) nextIndex--;
			else if (i === this.index) nextIndex = Math.max(-1, kept.length - 1);
		}
		this.entries = kept;
		this.index = kept.length ? Math.max(0, Math.min(nextIndex, kept.length - 1)) : -1;
		this.collapseAdjacent();
	}

	private collapseAdjacent(): void {
		for (let i = 1; i < this.entries.length; ) {
			if (sameNavEntry(this.entries[i - 1], this.entries[i])) {
				this.entries.splice(i, 1);
				if (i <= this.index) this.index--;
			} else {
				i++;
			}
		}
	}
}
