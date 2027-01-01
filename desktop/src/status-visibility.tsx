import { createContext, type RefObject, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { TileStatus } from "./standing.ts";

/** Fraction of a status-bearing tile, header, row, or tab that must sit inside its scroll viewport to count as clearly in sight. */
export const CLEARLY_VISIBLE = 0.8;

/** Active status footprint of an agent: which sessions have a standing, plus whether an approval lives on another agent's tab. */
export interface AgentActiveStatus {
	sessions: readonly string[];
	hasCrossTabWait: boolean;
}

/** What currently clearly-visible on-screen indicators already reveal for one agent. */
export interface AgentVisibilityCoverage {
	/** A full-agent badge (favorites rail agent tile or unfiltered sidebar agent header) is clearly visible. */
	full: boolean;
	/** Individual sessions clearly visible via a filtered/zone agent header, open chat tab, or sidebar conversation row. */
	sessions: ReadonlySet<string>;
}

/** True when any counter in a `TileStatus` is non-zero. */
export function hasTileStatus(status?: TileStatus): boolean {
	if (!status) return false;
	return status.waits > 0 || status.failed > 0 || status.unread > 0 || status.working > 0 || status.queued > 0 || status.draft > 0 || status.background > 0;
}

/**
 * Whether every active status of `agent` is already clearly visible somewhere on screen
 * (favorites rail, sidebar agent header, open tab, or sidebar conversation row).
 */
export function isAgentStatusCoveredOnScreen(
	active: AgentActiveStatus,
	coverage: AgentVisibilityCoverage | undefined,
): boolean {
	if (!coverage) return false;
	if (coverage.full) return true;
	if (active.hasCrossTabWait || active.sessions.length === 0) return false;
	for (const session of active.sessions) {
		if (!coverage.sessions.has(session)) return false;
	}
	return true;
}

/** Drops agents from `calling` whose full live status is already clearly visible elsewhere on screen. */
export function filterOffscreenCalling<T extends { agent: { id: string } }>(
	calling: readonly T[],
	activeOf: (agent: string) => AgentActiveStatus,
	coverage: ReadonlyMap<string, AgentVisibilityCoverage>,
): T[] {
	if (!calling.length || !coverage.size) return [...calling];
	return calling.filter((item) => !isAgentStatusCoveredOnScreen(activeOf(item.agent.id), coverage.get(item.agent.id)));
}

// ---- DOM IntersectionObserver tracker ----------------------------------------------------------

/** Whether an enclosing panel (favorites rail, sidebar column, or mobile sheet) is currently open and visible. */
export const StatusSurfaceActive = createContext(true);

interface TrackedTarget {
	el: HTMLElement;
	root: HTMLElement | null;
	agent: string;
	full: boolean;
	sessions: readonly string[];
	visible: boolean;
}

interface ObserverPool {
	observer: IntersectionObserver;
	targets: Set<HTMLElement>;
}

const EMPTY_SESSIONS: readonly string[] = [];
const EMPTY_COVERAGE: ReadonlyMap<string, AgentVisibilityCoverage> = new Map();
const THRESHOLDS = [0, 0.25, 0.5, CLEARLY_VISIBLE, 1];

const tracked = new Map<HTMLElement, TrackedTarget>();
const pools = new WeakMap<Element, ObserverPool>();
let viewportPool: ObserverPool | undefined;
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, AgentVisibilityCoverage> = EMPTY_COVERAGE;

function isClearlyInRect(el: HTMLElement, root: HTMLElement | null): boolean {
	const r = el.getBoundingClientRect();
	if (r.width <= 0 || r.height <= 0) return false;
	const bounds = root
		? root.getBoundingClientRect()
		: { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
	if (bounds.width <= 0 || bounds.height <= 0) return false;
	const ix = Math.max(0, Math.min(r.right, bounds.right) - Math.max(r.left, bounds.left));
	const iy = Math.max(0, Math.min(r.bottom, bounds.bottom) - Math.max(r.top, bounds.top));
	return (ix * iy) / (r.width * r.height) >= CLEARLY_VISIBLE;
}

function sameCoverage(a: ReadonlyMap<string, AgentVisibilityCoverage>, b: ReadonlyMap<string, AgentVisibilityCoverage>): boolean {
	if (a.size !== b.size) return false;
	for (const [agent, ca] of a) {
		const cb = b.get(agent);
		if (!cb || ca.full !== cb.full || ca.sessions.size !== cb.sessions.size) return false;
		for (const s of ca.sessions) if (!cb.sessions.has(s)) return false;
	}
	return true;
}

function rebuildSnapshot(): void {
	const next = new Map<string, { full: boolean; sessions: Set<string> }>();
	for (const entry of tracked.values()) {
		if (!entry.visible) continue;
		let cov = next.get(entry.agent);
		if (!cov) {
			cov = { full: false, sessions: new Set() };
			next.set(entry.agent, cov);
		}
		if (entry.full) cov.full = true;
		else for (const s of entry.sessions) cov.sessions.add(s);
	}
	if (sameCoverage(snapshot, next)) return;
	snapshot = next;
	for (const fn of listeners) fn();
}

function handleEntries(entries: IntersectionObserverEntry[]): void {
	let changed = false;
	for (const e of entries) {
		const item = tracked.get(e.target as HTMLElement);
		if (!item) continue;
		const visible =
			e.isIntersecting &&
			e.boundingClientRect.width > 0 &&
			e.boundingClientRect.height > 0 &&
			e.intersectionRatio >= CLEARLY_VISIBLE;
		if (item.visible !== visible) {
			item.visible = visible;
			changed = true;
		}
	}
	if (changed) rebuildSnapshot();
}

function poolFor(root: HTMLElement | null): ObserverPool | undefined {
	if (typeof IntersectionObserver === "undefined") return undefined;
	if (root) {
		let pool = pools.get(root);
		if (!pool) {
			pool = { observer: new IntersectionObserver(handleEntries, { root, threshold: THRESHOLDS }), targets: new Set() };
			pools.set(root, pool);
		}
		return pool;
	}
	if (!viewportPool) {
		viewportPool = { observer: new IntersectionObserver(handleEntries, { root: null, threshold: THRESHOLDS }), targets: new Set() };
	}
	return viewportPool;
}

function releaseFromPool(root: HTMLElement | null, el: HTMLElement): void {
	const pool = root ? pools.get(root) : viewportPool;
	if (!pool) return;
	pool.observer.unobserve(el);
	pool.targets.delete(el);
	if (pool.targets.size === 0) {
		pool.observer.disconnect();
		if (root) pools.delete(root);
		else viewportPool = undefined;
	}
}

function registerTarget(el: HTMLElement, agent: string, full: boolean, sessions: readonly string[]): void {
	const root = el.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
	const existing = tracked.get(el);
	if (existing && existing.root === root) {
		existing.agent = agent;
		existing.full = full;
		existing.sessions = sessions;
		existing.visible = isClearlyInRect(el, root);
		rebuildSnapshot();
		return;
	}
	if (existing) unregisterTarget(el);
	const pool = poolFor(root);
	if (!pool) return;
	const entry: TrackedTarget = { el, root, agent, full, sessions, visible: isClearlyInRect(el, root) };
	tracked.set(el, entry);
	pool.targets.add(el);
	pool.observer.observe(el);
	rebuildSnapshot();
}

function unregisterTarget(el: HTMLElement): void {
	const existing = tracked.get(el);
	if (!existing) return;
	tracked.delete(el);
	releaseFromPool(existing.root, el);
	if (existing.visible) rebuildSnapshot();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => EMPTY_COVERAGE;

export interface StatusIndicatorSpec {
	agent: string;
	full?: boolean;
	sessions?: readonly string[];
	enabled: boolean;
	/** Optional ancestor selector to observe instead of `ref.current` itself (e.g. `[role=tab]`). */
	observeClosest?: string;
}

/**
 * Registers an on-screen status indicator (favorites rail tile, sidebar agent header, open tab, or conversation row)
 * so the top-bar `ActivityRow` omits agents whose full active status is already clearly in sight.
 */
export function useStatusIndicator(ref: RefObject<HTMLElement | null>, spec: StatusIndicatorSpec): void {
	const surfaceActive = useContext(StatusSurfaceActive);
	const { agent, full = false, sessions, enabled, observeClosest } = spec;
	const sessionsKey = sessions?.length ? sessions.join("\0") : "";
	useLayoutEffect(() => {
		if (!surfaceActive || !enabled || !agent) return;
		const node = ref.current;
		const el = node && observeClosest ? (node.closest<HTMLElement>(observeClosest) ?? node) : node;
		if (!el) return;
		const list = sessionsKey ? sessionsKey.split("\0") : EMPTY_SESSIONS;
		registerTarget(el, agent, full, list);
		return () => unregisterTarget(el);
	}, [surfaceActive, enabled, agent, full, sessionsKey, observeClosest, ref]);
}

/** Zero-layout helper for lists (like the favorites rail) that observes its direct parent element. */
export function StatusVisibilityBeacon({ agent, full, sessions, enabled }: Omit<StatusIndicatorSpec, "observeClosest">) {
	const surfaceActive = useContext(StatusSurfaceActive);
	const ref = useRef<HTMLSpanElement>(null);
	const sessionsKey = sessions?.length ? sessions.join("\0") : "";
	useLayoutEffect(() => {
		if (!surfaceActive || !enabled || !agent) return;
		const el = ref.current?.parentElement;
		if (!el) return;
		const list = sessionsKey ? sessionsKey.split("\0") : EMPTY_SESSIONS;
		registerTarget(el, agent, Boolean(full), list);
		return () => unregisterTarget(el);
	}, [surfaceActive, enabled, agent, full, sessionsKey]);
	return <span ref={ref} hidden aria-hidden />;
}

/** Filters `calling` to only agents whose status is not already completely visible elsewhere on screen. */
export function useOffscreenCalling<T extends { agent: { id: string } }>(
	calling: readonly T[],
	activeOf: (agent: string) => AgentActiveStatus,
): T[] {
	const coverage = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
	return filterOffscreenCalling(calling, activeOf, coverage);
}
