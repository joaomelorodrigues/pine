// Shared per-window layout, persistence snapshot, and cascading geometry helpers.
// Pure TypeScript with no Electron or DOM runtime dependency so main, preload, renderer, and tests can share it.
import { isQuotePart, type SentQuote } from "../../src/quotes.ts";
import { readReferences, type SentReference } from "../../src/references.ts";
import { cleanSaved, type Saved } from "../src/dock.ts";

/** An attachment carried in an unsent draft when moving a tab to a new window. */
export interface WindowAttachment {
	name: string;
	size: number;
	data: string;
	preview?: string;
	/** A file or folder that goes with the message by its path. */
	path?: string;
}

/** A quote carried in an unsent draft when moving a tab to a new window. */
export interface WindowQuote extends SentQuote {
	id: number;
	tab: string;
}

/** Unsent composer state transferred with a tab to a new window. */
export interface WindowDraft {
	draft: string;
	attachments: WindowAttachment[];
	quotes?: WindowQuote[];
	references?: SentReference[];
}

/** Reference to an open chat conversation tab. */
export interface WindowTabRef {
	agent: string;
	session: string;
}

/** Per-window panel widths in pixels. */
export interface WindowWidths {
	sidebar?: number;
	code?: number;
	aside?: number;
	view?: number;
	/** The tree of the Files tab. */
	files?: number;
}

/** Complete per-window tab and panel layout snapshot. */
export interface WindowLayout {
	host?: string;
	tabs: WindowTabRef[];
	active: number;
	/** The active tab (a conversation, or a non-chat tab such as Settings, Files, Events, or Manual). */
	activeItem?: ActiveTabRef;
	noTab?: boolean;
	sidebar: boolean;
	/** Whether the narrow favorites icon rail beside the sidebar is open. */
	favoritesRail?: boolean;
	code: boolean;
	/** Which view of the side panel is open ("files", "changes", "terminal", "browser", ...). */
	codeView?: CodeViewName;
	/** How the Code pane's own tabs are split and arranged (desktop/src/dock.ts). */
	codeDock?: Saved<CodeTabName>;
	/** Last selected range of the Changes view ("base", "changes", "turn"), restored when returning to Changes. */
	changesRange?: ChangesRangeName;
	/** Open file path in the Files view, per conversation key ("agent:session") or "home" for the Files tab. */
	codeFiles?: Record<string, string>;
	/** Settings tab state (selected section and agent page), when kept. */
	settings?: WindowSettingsState;
	/** Saved scroll positions ("sidebar", "chat:<agent>:<session>", "file:<at>:<path>"). */
	scroll?: Record<string, number>;
	/** Whether the browser's aside was open: a window of an app before the browser went into the side panel. Read, never written. */
	aside: boolean;
	view: boolean;
	order?: string[];
	/** How the tabs and panes are arranged (desktop/src/dock.ts), conversations and non-chat tabs by name. */
	dock?: Saved<DockItem>;
	widths: WindowWidths;
	folded: string[];
	lens?: Lens;
	pinned?: string[];
	/** The names the owner gave folders in the side bar, by folder. */
	named?: Record<string, string>;
	/** The colors the owner gave sidebar collapsible sections (folders, zones, agents), by section key (`#rrggbb`). */
	colored?: Record<string, string>;
	/** How each lens's list is grouped, where the owner chose: a lens to a group-by, both checked by the page. */
	grouped?: Record<string, string>;
	/** How each lens's list is ordered, where the owner chose: a lens to "last:down", "name:up" and the like, checked by the page. */
	sorted?: Record<string, string>;
	/** The filters that are on in each lens: a lens to filter names, checked by the page. */
	filtered?: Record<string, string[]>;
	/** The agents the side bar shows, where it does not show all of them. */
	shown?: string[];
	/** When true, pinned conversations appear only in the Pinned zone and are hidden from the list below. */
	pinnedOnlyHere?: boolean;
	/** Default `onlyHere` for newly created custom zones, updated when toggling the global "Only show in zones" master control (default true). */
	onlyShowInZones?: boolean;
	/** Whether the populated Archive zone is shown at rest in the sidebar (default true; the drag-reveal drop target stays active when false). */
	showArchive?: boolean;
	/** Whether ephemeral `_t...` sessions are shown in the sidebar list (default true). */
	showEphemeral?: boolean;
	/** Ordered list of inline detail badges shown on sidebar session rows (default `["git", "model"]`; `[]` hides all). */
	sessionDetails?: SessionDetail[];
	/** User-defined sidebar exclusion rules (plain substring or `/regex/flags`). */
	hideRules?: HideRule[];
	/** Per-zone view overrides ("pinned", "archive", or custom zone ids) when "Global defaults" is unchecked. */
	zoneViews?: Record<string, ZoneViewSaved>;
	/** Pinned shortcuts shown in the favorites icon rail (agents, folders, saved views, app pages, and dividers). */
	favorites?: SidebarFavorite[];
}

/** A user-defined sidebar exclusion rule (plain substring or `/regex/flags`). */
export interface HideRule {
	pattern: string;
	enabled: boolean;
}

/** Inline detail chips configurable (checked and reordered) on sidebar session rows via the view menu's "Sessions" section. */
export const SESSION_DETAILS = ["git", "model", "folder", "mode", "reasoning"] as const;
export type SessionDetail = (typeof SESSION_DETAILS)[number];
export const DEFAULT_SESSION_DETAILS: readonly SessionDetail[] = ["git", "model"];

const VALID_SESSION_DETAIL = new Set<string>(SESSION_DETAILS);

/** Sanitizes a persisted ordered list of sidebar session-row details (`undefined` means default; `[]` means explicitly none). */
export function cleanSessionDetails(raw: unknown): SessionDetail[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: SessionDetail[] = [];
	for (const item of raw) {
		if (typeof item === "string" && VALID_SESSION_DETAIL.has(item) && !seen.has(item)) {
			seen.add(item);
			out.push(item as SessionDetail);
		}
	}
	return out;
}

export const SIDEBAR_FAVORITE_ICONS = ["message", "inbox", "layers", "sparkles", "zap", "star", "clock", "folder", "filter", "bot", "bookmark", "grid", "events", "files", "settings", "book"] as const;
export type SidebarFavoriteIcon = (typeof SIDEBAR_FAVORITE_ICONS)[number];

/** One pinned shortcut (or visual divider) on the sidebar's favorites icon rail. */
export type SidebarFavorite =
	| { id: string; kind: "ask"; label?: string; icon?: SidebarFavoriteIcon; initials?: string; color?: string }
	| { id: string; kind: "agent"; agent: string; label?: string }
	| { id: string; kind: "folder"; folder: string; label?: string; code?: string; color?: string }
	| { id: string; kind: "view"; label: string; icon?: SidebarFavoriteIcon; initials?: string; color?: string; lens: Lens; scope?: string[]; folder?: string; group?: string[]; sort?: string; filters?: string[] }
	| { id: string; kind: "tab"; tab: NonChatTab; label?: string; icon?: SidebarFavoriteIcon; initials?: string; color?: string }
	| { id: string; kind: "divider" };

/** Per-zone view overrides persisted per window/environment; absent means Global defaults is on. */
export interface ZoneViewSaved {
	global?: boolean;
	group?: string;
	sort?: string;
	filters?: string[];
	layout?: "flush" | "tree" | "curved";
}

/** The sidebar lenses, in tab order ("all" is Agents: the agents and their conversations). Single source of truth for both Electron main and renderer. */
export const LENSES = ["all", "work", "automations"] as const;

export type Lens = (typeof LENSES)[number];

export const DEFAULT_LENS: Lens = "all";

export const isLens = (value: unknown): value is Lens => typeof value === "string" && (LENSES as readonly string[]).includes(value);

/** Non-chat tabs that can be persisted in a window's dock and restored across restarts. */
export const NON_CHAT_TABS = ["settings", "files", "events", "manual", "view"] as const;

export type NonChatTab = (typeof NON_CHAT_TABS)[number];

export const isNonChatTab = (value: unknown): value is NonChatTab => typeof value === "string" && (NON_CHAT_TABS as readonly string[]).includes(value);

/** Side panel views that can be persisted across restarts. */
export const CODE_VIEWS = ["agent", "participants", "files", "artifacts", "changes", "base", "turn", "running", "board", "terminal", "browser", "design", "canvas"] as const;

export type CodeViewName = (typeof CODE_VIEWS)[number];

export const isCodeView = (value: unknown): value is CodeViewName => typeof value === "string" && (CODE_VIEWS as readonly string[]).includes(value);

/** Top-level tool tabs inside the Code pane, in their canonical order. */
export const CODE_TABS = ["changes", "files", "terminal", "browser", "design", "canvas", "agent", "participants", "running", "board"] as const;

export type CodeTabName = (typeof CODE_TABS)[number];

export const isCodeTab = (value: unknown): value is CodeTabName => typeof value === "string" && (CODE_TABS as readonly string[]).includes(value);

/** Sanitizes a saved Code pane split tree, guaranteeing each tool tab appears at most once across all groups. */
export function cleanCodeDock(raw: unknown): Saved<CodeTabName> | undefined {
	const seen = new Set<CodeTabName>();
	const cleaned = cleanSaved(raw, (x) => {
		if (!isCodeTab(x) || seen.has(x)) return undefined;
		seen.add(x);
		return x;
	});
	if (!cleaned) return undefined;
	const pruneSaved = (node: Saved<CodeTabName>): Saved<CodeTabName> | undefined => {
		if (node.kind === "group") {
			if (!node.items.length) return undefined;
			const front = node.front !== undefined && node.front >= 0 && node.front < node.items.length ? node.front : undefined;
			return { kind: "group", items: node.items, ...(front !== undefined ? { front } : {}) };
		}
		const children: Saved<CodeTabName>[] = [];
		const sizes: number[] = [];
		node.children.forEach((c, i) => {
			const kept = pruneSaved(c);
			if (kept) (children.push(kept), sizes.push(node.sizes[i] ?? 0));
		});
		if (!children.length) return undefined;
		if (children.length === 1) return children[0];
		const sum = sizes.reduce((a, b) => a + b, 0);
		const norm = sum > 0 ? sizes.map((s) => s / sum) : sizes.map(() => 1 / sizes.length);
		return { kind: "split", dir: node.dir, children, sizes: norm };
	};
	return pruneSaved(cleaned);
}

/** Ranges of the Changes view in the side panel, from broadest to narrowest. */
export const CHANGES_RANGES = ["base", "changes", "turn"] as const;

export type ChangesRangeName = (typeof CHANGES_RANGES)[number];

export const isChangesRange = (value: unknown): value is ChangesRangeName => typeof value === "string" && (CHANGES_RANGES as readonly string[]).includes(value);

/** Reference to whichever tab is active in a window (chat conversation or non-chat tab). */
export type ActiveTabRef = WindowTabRef | NonChatTab;

/** Persisted state for the Settings tab. */
export interface WindowSettingsState {
	section?: string;
	agent?: string;
}

/** An item of a kept arrangement: a conversation, a non-chat tab, or one of the panes. */
export type DockItem = WindowTabRef | NonChatTab | "code" | "view";

/** Sanitizes an active tab reference. */
export function cleanActiveTabRef(raw: unknown): ActiveTabRef | undefined {
	if (isNonChatTab(raw)) return raw;
	const [tab] = cleanTabs([raw]);
	return tab;
}

/** Sanitizes an item of a kept arrangement. */
export function cleanDockItem(raw: unknown): DockItem | undefined {
	if (raw === "code" || raw === "view" || isNonChatTab(raw)) return raw;
	const [tab] = cleanTabs([raw]);
	return tab;
}

/** Chrome-only layout preserved as the fallback when reopening after all windows are closed. */
export type ChromeLayout = Pick<WindowLayout, "sidebar" | "favoritesRail" | "aside" | "view" | "codeView" | "codeDock" | "changesRange" | "order" | "widths" | "folded" | "lens" | "pinned" | "named" | "colored" | "grouped" | "sorted" | "filtered" | "shown" | "pinnedOnlyHere" | "onlyShowInZones" | "showArchive" | "showEphemeral" | "sessionDetails" | "hideRules" | "zoneViews" | "favorites">;

/** Per-environment sidebar configuration kept separately for each pine environment (`host ?? ""`). */
export type EnvSidebar = Pick<WindowLayout, "lens" | "shown" | "grouped" | "sorted" | "filtered" | "folded" | "pinned" | "named" | "colored" | "pinnedOnlyHere" | "onlyShowInZones" | "showArchive" | "showEphemeral" | "sessionDetails" | "hideRules" | "zoneViews" | "favorites">;

/** Options for opening a new desktop window via `bridge.newWindow`. */
export interface NewWindowOptions {
	/** Target machine host; `null` explicitly opens this computer's local pine; `undefined` inherits caller's environment. */
	host?: string | null;
	/** Open directly with this single conversation tab. */
	tab?: WindowTabRef;
	/** True when moving an existing tab from the calling window (preserves local PTY and skips closeSession). */
	moveFrom?: boolean;
	/** Unsent draft state to seed into `tab` in the new window. */
	draft?: WindowDraft;
}

/** Window screen geometry persisted in prefs.json. */
export interface WindowBounds {
	x?: number;
	y?: number;
	width: number;
	height: number;
	maximized?: boolean;
	fullScreen?: boolean;
}

/** Persisted snapshot of one open desktop window in prefs.json. */
export interface WindowSnapshot {
	bounds?: WindowBounds;
	host?: string;
	layout?: WindowLayout;
}

/** Maximum number of open/persisted desktop windows. */
export const MAX_WINDOWS = 20;

const MAX_DRAFT_ATTACHMENTS = 50;
const MAX_DRAFT_QUOTES = 20;

const VALID_BESIDE = new Set(["code", "aside", "view"]);

/** Sanitizes a persisted or IPC-supplied pixel width. */
function cleanWidth(value: unknown): number | undefined {
	const n = Number(value);
	return Number.isFinite(n) && n >= 120 && n <= 2000 ? Math.round(n) : undefined;
}

/** Sanitizes panel widths. */
export function cleanWidths(raw: unknown): WindowWidths {
	if (!raw || typeof raw !== "object") return {};
	const w = raw as Record<string, unknown>;
	const out: WindowWidths = {};
	const sidebar = cleanWidth(w.sidebar);
	const code = cleanWidth(w.code);
	const aside = cleanWidth(w.aside);
	const view = cleanWidth(w.view);
	if (sidebar !== undefined) out.sidebar = sidebar;
	if (code !== undefined) out.code = code;
	if (aside !== undefined) out.aside = aside;
	if (view !== undefined) out.view = view;
	const files = cleanWidth(w.files);
	if (files !== undefined) out.files = files;
	return out;
}

/** Sanitizes a list of chat tab references. */
export function cleanTabs(raw: unknown): WindowTabRef[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: WindowTabRef[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const agent = typeof (item as Record<string, unknown>).agent === "string" ? (item as Record<string, unknown>).agent as string : "";
		const session = typeof (item as Record<string, unknown>).session === "string" ? (item as Record<string, unknown>).session as string : "";
		if (!agent || !session) continue;
		const key = `${agent}:${session}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ agent, session });
		if (out.length >= 50) break;
	}
	return out;
}

/** Sanitizes a panel order array. */
function cleanOrder(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out = raw.filter((v): v is string => typeof v === "string" && VALID_BESIDE.has(v));
	return out.length ? [...new Set(out)] : undefined;
}

/** Sanitizes folded keys: a group of conversations, a section of the side bar (an agent, a folder, a day), a pin. */
function cleanFolded(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 400))].slice(0, 500);
}

/** Whether `key` is a lens name ("all", "automations") or one agent's view of a lens ("all:dev"). */
function isViewKey(key: string): boolean {
	if (isLens(key)) return true;
	const colon = key.indexOf(":");
	if (colon <= 0 || key.includes("\0")) return false;
	const lens = key.slice(0, colon);
	if (!isLens(lens)) return false;
	const rest = key.slice(colon + 1);
	if (!rest) return false;
	if (rest.startsWith("folder:")) {
		const folder = rest.slice("folder:".length);
		return lens === "all" && folder.length > 0 && folder.length <= 400;
	}
	const folderIdx = rest.indexOf(":folder:");
	if (folderIdx >= 0) {
		const agent = rest.slice(0, folderIdx);
		const folder = rest.slice(folderIdx + ":folder:".length);
		return lens === "all" && agent.length > 0 && agent.length <= 60 && folder.length > 0 && folder.length <= 400;
	}
	return rest.length <= 60;
}

/** Sanitizes the owner's group-by, or order, of each lens (and each single agent's view of it): key to a short word ("folder", "folder,time", "name:up", "active,last:down"). Whether the lens has it, the page decides. */
function cleanGrouped(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, group] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) if (isViewKey(key) && typeof group === "string" && /^[a-z]{1,20}(,[a-z]{1,20}){0,3}(:[a-z]{1,10})?$/.test(group)) out[key] = group;
	return Object.keys(out).length ? out : undefined;
}

/** Sanitizes the filters that are on in each lens (and each single agent's view of it): key to a few short words. Whether the lens has them, the page decides. */
function cleanFiltered(raw: unknown): Record<string, string[]> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string[]> = {};
	for (const [key, filters] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
		if (!isViewKey(key) || !Array.isArray(filters)) continue;
		const on = [...new Set(filters.filter((f): f is string => typeof f === "string" && /^[a-z]{1,20}$/.test(f)))].slice(0, 10);
		if (on.length) out[key] = on;
	}
	return Object.keys(out).length ? out : undefined;
}

/** Sanitizes the agents the side bar shows: agent ids, as plain short text. Whether there is such an agent, the page decides. */
function cleanShown(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out = [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 60))].slice(0, 100);
	return out.length ? out : undefined;
}

/** Sanitizes the names given to folders: a folder's path to a short name, both plain text. */
function cleanNamed(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [folder, name] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
		if (typeof name !== "string" || !folder || folder.length > 400) continue;
		const trimmed = name.trim().slice(0, 60);
		if (trimmed) out[folder] = trimmed;
	}
	return Object.keys(out).length ? out : undefined;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Sanitizes the colors given to sidebar collapsible sections: a section key to a `#rrggbb` hex string. */
function cleanColored(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, color] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
		if (!key || key.length > 420 || key.includes("\0") || typeof color !== "string" || !HEX_COLOR.test(color)) continue;
		out[key] = color.toLowerCase();
	}
	return Object.keys(out).length ? out : undefined;
}

/** Sanitizes open file paths per conversation (or "home" for the Files tab). */
function cleanCodeFiles(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, file] of Object.entries(raw as Record<string, unknown>)) {
		if (!key || key.length > 200 || typeof file !== "string" || !file || file.length > 400 || file.includes("\0")) continue;
		out[key] = file;
		if (Object.keys(out).length >= 50) break;
	}
	return Object.keys(out).length ? out : undefined;
}

/** Sanitizes persisted Settings tab state. */
function cleanSettings(raw: unknown): WindowSettingsState | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const section = typeof r.section === "string" && /^[a-z0-9-]{1,40}$/.test(r.section) ? r.section : undefined;
	const agent = typeof r.agent === "string" && r.agent.length > 0 && r.agent.length <= 60 ? r.agent : undefined;
	if (!section && !agent) return undefined;
	return { ...(section ? { section } : {}), ...(agent ? { agent } : {}) };
}

/** Sanitizes persisted scroll offsets (in CSS pixels, non-zero positive integers). */
function cleanScroll(raw: unknown): Record<string, number> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, number> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!key || key.length > 400 || key.includes("\0")) continue;
		const n = Number(value);
		if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) continue;
		out[key] = Math.round(n);
		if (Object.keys(out).length >= 100) break;
	}
	return Object.keys(out).length ? out : undefined;
}

const isSidebarLayout = (v: unknown): v is "flush" | "tree" | "curved" => v === "flush" || v === "tree" || v === "curved";

function cleanZoneViews(raw: unknown): Record<string, ZoneViewSaved> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, ZoneViewSaved> = {};
	for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
		if (!id || id.length > 80 || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const r = entry as Record<string, unknown>;
		if (r.global === true) continue;
		const group = typeof r.group === "string" && r.group.trim() && r.group.length <= 80 ? r.group.trim() : undefined;
		const sort = typeof r.sort === "string" && r.sort.trim() && r.sort.length <= 80 ? r.sort.trim() : undefined;
		const filters = Array.isArray(r.filters)
			? [...new Set(r.filters.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 40))].slice(0, 12)
			: undefined;
		const layout = isSidebarLayout(r.layout) ? r.layout : undefined;
		if (r.global !== false && !group && !sort && !filters?.length && !layout) continue;
		out[id] = {
			global: false,
			...(group ? { group } : {}),
			...(sort ? { sort } : {}),
			...(filters?.length ? { filters } : {}),
			...(layout ? { layout } : {}),
		};
		if (Object.keys(out).length >= 50) break;
	}
	return Object.keys(out).length ? out : undefined;
}

function cloneZoneViews(views?: Record<string, ZoneViewSaved>): Record<string, ZoneViewSaved> | undefined {
	if (!views || !Object.keys(views).length) return undefined;
	return Object.fromEntries(
		Object.entries(views).map(([id, v]) => [
			id,
			{
				...(v.global === false ? { global: false } : {}),
				...(v.group ? { group: v.group } : {}),
				...(v.sort ? { sort: v.sort } : {}),
				...(v.filters?.length ? { filters: [...v.filters] } : {}),
				...(v.layout ? { layout: v.layout } : {}),
			},
		]),
	);
}

const FAV_HEX = /^#[0-9a-f]{6}$/i;
const FAV_GROUPS = new Set(["agent", "folder", "time", "none", "kind"]);
const FAV_FILTERS = new Set(["unread", "working", "drafts", "pinned", "active", "needs", "errors"]);
const favGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Custom text or emoji for a favorites tile: one or two graphemes, each a letter, digit, or emoji,
 * with no space or control character (matches `isInitials` in `src/config.ts` and `isAgentInitials`).
 */
export function isFavoriteInitials(v: unknown): v is string {
	if (typeof v !== "string" || !v || v.length > 32 || /[\p{White_Space}\p{Cc}]/u.test(v)) return false;
	const parts = [...favGraphemes.segment(v)].map((g) => g.segment);
	return parts.length <= 2 && parts.every((g) => /^[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(g));
}

function cleanFolderCode(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 32 || /[\p{White_Space}\p{Cc}]/u.test(trimmed)) return undefined;
	return [...favGraphemes.segment(trimmed)].slice(0, 3).map((g) => g.segment).join("") || undefined;
}

/** Sanitizes a list of pinned sidebar favorites (undefined when omitted so defaults can seed; `[]` when explicitly emptied). */
export function cleanFavorites(raw: unknown): SidebarFavorite[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: SidebarFavorite[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const r = item as Record<string, unknown>;
		const id = typeof r.id === "string" && r.id.trim() && r.id.length <= 80 && !r.id.includes("\0") ? r.id.trim() : undefined;
		if (!id || seen.has(id)) continue;
		const label = typeof r.label === "string" && r.label.trim() && !r.label.includes("\0") ? r.label.trim().slice(0, 60) : undefined;
		if (r.kind === "ask") {
			const icon = typeof r.icon === "string" && (SIDEBAR_FAVORITE_ICONS as readonly string[]).includes(r.icon) ? (r.icon as SidebarFavoriteIcon) : undefined;
			const initials = typeof r.initials === "string" && isFavoriteInitials(r.initials.trim()) ? r.initials.trim() : undefined;
			const color = typeof r.color === "string" && FAV_HEX.test(r.color) ? r.color.toLowerCase() : undefined;
			seen.add(id);
			out.push({
				id,
				kind: "ask",
				...(label ? { label } : {}),
				...(icon ? { icon } : {}),
				...(initials ? { initials } : {}),
				...(color ? { color } : {}),
			});
		} else if (r.kind === "agent") {
			const agent = typeof r.agent === "string" && r.agent.trim() && r.agent.length <= 80 && !r.agent.includes("\0") ? r.agent.trim() : undefined;
			if (!agent) continue;
			seen.add(id);
			out.push({ id, kind: "agent", agent, ...(label ? { label } : {}) });
		} else if (r.kind === "folder") {
			const folder = typeof r.folder === "string" && r.folder.trim() && r.folder.length <= 400 && !r.folder.includes("\0") ? r.folder.trim() : undefined;
			if (!folder) continue;
			const code = cleanFolderCode(r.code);
			const color = typeof r.color === "string" && FAV_HEX.test(r.color) ? r.color.toLowerCase() : undefined;
			seen.add(id);
			out.push({ id, kind: "folder", folder, ...(label ? { label } : {}), ...(code ? { code } : {}), ...(color ? { color } : {}) });
		} else if (r.kind === "view") {
			const lens = isLens(r.lens) ? r.lens : undefined;
			if (!lens || !label) continue;
			const icon = typeof r.icon === "string" && (SIDEBAR_FAVORITE_ICONS as readonly string[]).includes(r.icon) ? (r.icon as SidebarFavoriteIcon) : undefined;
			const initials = typeof r.initials === "string" && isFavoriteInitials(r.initials.trim()) ? r.initials.trim() : undefined;
			const color = typeof r.color === "string" && FAV_HEX.test(r.color) ? r.color.toLowerCase() : undefined;
			const scope = Array.isArray(r.scope)
				? [...new Set(r.scope.filter((x): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 80 && !x.includes("\0")))].slice(0, 20)
				: undefined;
			const folder = typeof r.folder === "string" && r.folder.trim() && r.folder.length <= 400 && !r.folder.includes("\0") ? r.folder.trim() : undefined;
			const group = Array.isArray(r.group)
				? [...new Set(r.group.filter((x): x is string => typeof x === "string" && FAV_GROUPS.has(x)))].slice(0, 4)
				: undefined;
			const sort = typeof r.sort === "string" && /^[a-z]{1,20}(,[a-z]{1,20}){0,3}(:[a-z]{1,10})?$/.test(r.sort) ? r.sort : undefined;
			const filters = Array.isArray(r.filters)
				? [...new Set(r.filters.filter((x): x is string => typeof x === "string" && FAV_FILTERS.has(x)))].slice(0, 8)
				: undefined;
			seen.add(id);
			out.push({
				id,
				kind: "view",
				label,
				...(icon ? { icon } : {}),
				...(initials ? { initials } : {}),
				...(color ? { color } : {}),
				lens,
				...(scope?.length ? { scope } : {}),
				...(folder ? { folder } : {}),
				...(group?.length ? { group } : {}),
				...(sort ? { sort } : {}),
				...(filters?.length ? { filters } : {}),
			});
		} else if (r.kind === "tab") {
			if (!isNonChatTab(r.tab)) continue;
			const icon = typeof r.icon === "string" && (SIDEBAR_FAVORITE_ICONS as readonly string[]).includes(r.icon) ? (r.icon as SidebarFavoriteIcon) : undefined;
			const initials = typeof r.initials === "string" && isFavoriteInitials(r.initials.trim()) ? r.initials.trim() : undefined;
			const color = typeof r.color === "string" && FAV_HEX.test(r.color) ? r.color.toLowerCase() : undefined;
			seen.add(id);
			out.push({
				id,
				kind: "tab",
				tab: r.tab,
				...(label ? { label } : {}),
				...(icon ? { icon } : {}),
				...(initials ? { initials } : {}),
				...(color ? { color } : {}),
			});
		} else if (r.kind === "divider") {
			seen.add(id);
			out.push({ id, kind: "divider" });
		}
		if (out.length >= 60) break;
	}
	return out;
}

function cloneFavorites(list?: SidebarFavorite[]): SidebarFavorite[] | undefined {
	if (!list) return undefined;
	return list.map((f) =>
		f.kind === "view"
			? { ...f, ...(f.scope ? { scope: [...f.scope] } : {}), ...(f.group ? { group: [...f.group] } : {}), ...(f.filters ? { filters: [...f.filters] } : {}) }
			: { ...f },
	);
}

/** Sanitizes a `WindowLayout` from disk or IPC. */
export function cleanWindowLayout(raw: unknown): WindowLayout | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const tabs = cleanTabs(r.tabs);
	const activeNum = Number(r.active);
	const active = Number.isInteger(activeNum) && activeNum >= 0 ? Math.min(activeNum, Math.max(0, tabs.length - 1)) : 0;
	const activeItem = cleanActiveTabRef(r.activeItem);
	const host = typeof r.host === "string" && r.host ? r.host : undefined;
	const order = cleanOrder(r.order);
	const dock = cleanSaved(r.dock, cleanDockItem);
	const codeView = isCodeView(r.codeView) ? r.codeView : undefined;
	const codeDock = cleanCodeDock(r.codeDock);
	const changesRange = isChangesRange(r.changesRange) ? r.changesRange : undefined;
	const codeFiles = cleanCodeFiles(r.codeFiles);
	const settings = cleanSettings(r.settings);
	const scroll = cleanScroll(r.scroll);
	const lens = isLens(r.lens) ? r.lens : undefined;
	const pinned = cleanFolded(r.pinned);
	const named = cleanNamed(r.named);
	const colored = cleanColored(r.colored);
	const grouped = cleanGrouped(r.grouped);
	const sorted = cleanGrouped(r.sorted);
	const filtered = cleanFiltered(r.filtered);
	const shown = cleanShown(r.shown);
	const zoneViews = cleanZoneViews(r.zoneViews);
	const favorites = cleanFavorites(r.favorites);
	const hideRules = cleanHideRules(r.hideRules);
	const sessionDetails = cleanSessionDetails(r.sessionDetails);
	return {
		...(host ? { host } : {}),
		tabs,
		active,
		...(activeItem ? { activeItem } : {}),
		...(r.noTab === true ? { noTab: true } : {}),
		sidebar: r.sidebar !== false,
		...(r.favoritesRail === true ? { favoritesRail: true } : {}),
		code: r.code === true,
		...(codeView ? { codeView } : {}),
		...(codeDock ? { codeDock } : {}),
		...(changesRange ? { changesRange } : {}),
		...(codeFiles ? { codeFiles } : {}),
		...(settings ? { settings } : {}),
		...(scroll ? { scroll } : {}),
		aside: r.aside === true,
		view: r.view === true,
		...(order ? { order } : {}),
		...(dock ? { dock } : {}),
		widths: cleanWidths(r.widths),
		folded: cleanFolded(r.folded),
		...(lens ? { lens } : {}),
		...(pinned.length ? { pinned } : {}),
		...(named ? { named } : {}),
		...(colored ? { colored } : {}),
		...(grouped ? { grouped } : {}),
		...(sorted ? { sorted } : {}),
		...(filtered ? { filtered } : {}),
		...(shown ? { shown } : {}),
		...(r.pinnedOnlyHere === true ? { pinnedOnlyHere: true } : {}),
		...(r.onlyShowInZones === false ? { onlyShowInZones: false } : {}),
		...(r.showArchive === false ? { showArchive: false } : {}),
		...(r.showEphemeral === false ? { showEphemeral: false } : {}),
		...(sessionDetails !== undefined ? { sessionDetails } : {}),
		...(hideRules ? { hideRules } : {}),
		...(zoneViews ? { zoneViews } : {}),
		...(favorites !== undefined ? { favorites } : {}),
	};
}

/** Sanitizes a `ChromeLayout` fallback from disk. */
export function cleanChromeLayout(raw: unknown): ChromeLayout | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const order = cleanOrder(r.order);
	const codeView = isCodeView(r.codeView) ? r.codeView : undefined;
	const codeDock = cleanCodeDock(r.codeDock);
	const changesRange = isChangesRange(r.changesRange) ? r.changesRange : undefined;
	const lens = isLens(r.lens) ? r.lens : undefined;
	const pinned = cleanFolded(r.pinned);
	const named = cleanNamed(r.named);
	const colored = cleanColored(r.colored);
	const grouped = cleanGrouped(r.grouped);
	const sorted = cleanGrouped(r.sorted);
	const filtered = cleanFiltered(r.filtered);
	const shown = cleanShown(r.shown);
	const zoneViews = cleanZoneViews(r.zoneViews);
	const favorites = cleanFavorites(r.favorites);
	const hideRules = cleanHideRules(r.hideRules);
	const sessionDetails = cleanSessionDetails(r.sessionDetails);
	return {
		sidebar: r.sidebar !== false,
		...(r.favoritesRail === true ? { favoritesRail: true } : {}),
		aside: r.aside === true,
		view: r.view === true,
		...(codeView ? { codeView } : {}),
		...(codeDock ? { codeDock } : {}),
		...(changesRange ? { changesRange } : {}),
		...(order ? { order } : {}),
		widths: cleanWidths(r.widths),
		folded: cleanFolded(r.folded),
		...(lens ? { lens } : {}),
		...(pinned.length ? { pinned } : {}),
		...(named ? { named } : {}),
		...(colored ? { colored } : {}),
		...(grouped ? { grouped } : {}),
		...(sorted ? { sorted } : {}),
		...(filtered ? { filtered } : {}),
		...(shown ? { shown } : {}),
		...(r.pinnedOnlyHere === true ? { pinnedOnlyHere: true } : {}),
		...(r.onlyShowInZones === false ? { onlyShowInZones: false } : {}),
		...(r.showArchive === false ? { showArchive: false } : {}),
		...(r.showEphemeral === false ? { showEphemeral: false } : {}),
		...(sessionDetails !== undefined ? { sessionDetails } : {}),
		...(hideRules ? { hideRules } : {}),
		...(zoneViews ? { zoneViews } : {}),
		...(favorites !== undefined ? { favorites } : {}),
	};
}

/** Extracts the chrome-only portion of a full `WindowLayout`. */
export function chromeOf(layout: WindowLayout): ChromeLayout {
	return {
		sidebar: layout.sidebar,
		...(layout.favoritesRail ? { favoritesRail: true } : {}),
		aside: layout.aside,
		view: layout.view,
		...(layout.codeView ? { codeView: layout.codeView } : {}),
		...(layout.codeDock ? { codeDock: layout.codeDock } : {}),
		...(layout.changesRange ? { changesRange: layout.changesRange } : {}),
		...(layout.order ? { order: [...layout.order] } : {}),
		widths: { ...layout.widths },
		folded: [...layout.folded],
		...(layout.lens ? { lens: layout.lens } : {}),
		...(layout.pinned?.length ? { pinned: [...layout.pinned] } : {}),
		...(layout.named ? { named: { ...layout.named } } : {}),
		...(layout.colored ? { colored: { ...layout.colored } } : {}),
		...(layout.grouped ? { grouped: { ...layout.grouped } } : {}),
		...(layout.sorted ? { sorted: { ...layout.sorted } } : {}),
		...(layout.filtered ? { filtered: Object.fromEntries(Object.entries(layout.filtered).map(([lens, on]) => [lens, [...on]])) } : {}),
		...(layout.shown ? { shown: [...layout.shown] } : {}),
		...(layout.pinnedOnlyHere ? { pinnedOnlyHere: true } : {}),
		...(layout.onlyShowInZones === false ? { onlyShowInZones: false } : {}),
		...(layout.showArchive === false ? { showArchive: false } : {}),
		...(layout.showEphemeral === false ? { showEphemeral: false } : {}),
		...(layout.sessionDetails !== undefined ? { sessionDetails: [...layout.sessionDetails] } : {}),
		...(cloneHideRules(layout.hideRules) ? { hideRules: cloneHideRules(layout.hideRules) } : {}),
		...(cloneZoneViews(layout.zoneViews) ? { zoneViews: cloneZoneViews(layout.zoneViews) } : {}),
		...(layout.favorites !== undefined ? { favorites: cloneFavorites(layout.favorites) } : {}),
	};
}

/** Extracts the per-environment sidebar fields from a `WindowLayout` or `ChromeLayout`. */
export function sidebarOf(layout: Pick<ChromeLayout, keyof EnvSidebar>): EnvSidebar {
	return {
		folded: [...layout.folded],
		...(layout.lens ? { lens: layout.lens } : {}),
		...(layout.pinned?.length ? { pinned: [...layout.pinned] } : {}),
		...(layout.named ? { named: { ...layout.named } } : {}),
		...(layout.colored ? { colored: { ...layout.colored } } : {}),
		...(layout.grouped ? { grouped: { ...layout.grouped } } : {}),
		...(layout.sorted ? { sorted: { ...layout.sorted } } : {}),
		...(layout.filtered ? { filtered: Object.fromEntries(Object.entries(layout.filtered).map(([key, on]) => [key, [...on]])) } : {}),
		...(layout.shown?.length ? { shown: [...layout.shown] } : {}),
		...(layout.pinnedOnlyHere ? { pinnedOnlyHere: true } : {}),
		...(layout.onlyShowInZones === false ? { onlyShowInZones: false } : {}),
		...(layout.showArchive === false ? { showArchive: false } : {}),
		...(layout.showEphemeral === false ? { showEphemeral: false } : {}),
		...(layout.sessionDetails !== undefined ? { sessionDetails: [...layout.sessionDetails] } : {}),
		...(cloneHideRules(layout.hideRules) ? { hideRules: cloneHideRules(layout.hideRules) } : {}),
		...(cloneZoneViews(layout.zoneViews) ? { zoneViews: cloneZoneViews(layout.zoneViews) } : {}),
		...(layout.favorites !== undefined ? { favorites: cloneFavorites(layout.favorites) } : {}),
	};
}

/** Replaces only the environment-specific sidebar fields on a `ChromeLayout`, preserving window chrome (open state, widths, panels). */
export function withEnvSidebar(chrome: ChromeLayout, sidebar?: EnvSidebar): ChromeLayout {
	const next: ChromeLayout = {
		sidebar: chrome.sidebar,
		...(chrome.favoritesRail ? { favoritesRail: true } : {}),
		aside: chrome.aside,
		view: chrome.view,
		...(chrome.codeView ? { codeView: chrome.codeView } : {}),
		...(chrome.codeDock ? { codeDock: chrome.codeDock } : {}),
		...(chrome.changesRange ? { changesRange: chrome.changesRange } : {}),
		...(chrome.order ? { order: [...chrome.order] } : {}),
		widths: { ...chrome.widths },
		folded: [],
	};
	return sidebar ? { ...next, ...sidebarOf(sidebar) } : next;
}

/** Sanitizes a single per-environment sidebar snapshot from disk or localStorage. */
export function cleanEnvSidebar(raw: unknown): EnvSidebar | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const lens = isLens(r.lens) ? r.lens : undefined;
	const pinned = cleanFolded(r.pinned);
	const named = cleanNamed(r.named);
	const colored = cleanColored(r.colored);
	const grouped = cleanGrouped(r.grouped);
	const sorted = cleanGrouped(r.sorted);
	const filtered = cleanFiltered(r.filtered);
	const shown = cleanShown(r.shown);
	const zoneViews = cleanZoneViews(r.zoneViews);
	const favorites = cleanFavorites(r.favorites);
	const hideRules = cleanHideRules(r.hideRules);
	const sessionDetails = cleanSessionDetails(r.sessionDetails);
	return {
		folded: cleanFolded(r.folded),
		...(lens ? { lens } : {}),
		...(pinned.length ? { pinned } : {}),
		...(named ? { named } : {}),
		...(colored ? { colored } : {}),
		...(grouped ? { grouped } : {}),
		...(sorted ? { sorted } : {}),
		...(filtered ? { filtered } : {}),
		...(shown ? { shown } : {}),
		...(r.pinnedOnlyHere === true ? { pinnedOnlyHere: true } : {}),
		...(r.onlyShowInZones === false ? { onlyShowInZones: false } : {}),
		...(r.showArchive === false ? { showArchive: false } : {}),
		...(r.showEphemeral === false ? { showEphemeral: false } : {}),
		...(sessionDetails !== undefined ? { sessionDetails } : {}),
		...(hideRules ? { hideRules } : {}),
		...(zoneViews ? { zoneViews } : {}),
		...(favorites !== undefined ? { favorites } : {}),
	};
}

function cleanHideRules(raw: unknown): HideRule[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: HideRule[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const r = entry as Record<string, unknown>;
		if (typeof r.pattern !== "string") continue;
		const pattern = r.pattern.trim();
		if (!pattern || pattern.length > 200 || pattern.includes("\0") || seen.has(pattern)) continue;
		seen.add(pattern);
		out.push({ pattern, enabled: r.enabled !== false });
		if (out.length >= 50) break;
	}
	return out.length ? out : undefined;
}

function cloneHideRules(raw?: HideRule[]): HideRule[] | undefined {
	if (!raw?.length) return undefined;
	return raw.map((r) => ({ pattern: r.pattern, enabled: r.enabled }));
}

/** Sanitizes a map of per-environment sidebar configs (`host ?? ""` -> `EnvSidebar`), dropping removed remote hosts. */
export function cleanEnvSidebars(raw: unknown, hosts: string[]): Record<string, EnvSidebar> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, EnvSidebar> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		const allowed = key === "" || hosts.includes(key) || (key.startsWith("local:") && key.length > 6 && key.length <= 400);
		if (!allowed) continue;
		const cleaned = cleanEnvSidebar(value);
		if (!cleaned) continue;
		out[key] = cleaned;
		if (Object.keys(out).length >= 30) break;
	}
	return Object.keys(out).length ? out : undefined;
}

/** Sanitizes persisted window bounds. */
export function cleanBounds(raw: unknown): WindowBounds | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const width = Number(r.width);
	const height = Number(r.height);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 300 || height <= 200) return undefined;
	const x = Number(r.x);
	const y = Number(r.y);
	return {
		...(Number.isFinite(x) ? { x: Math.round(x) } : {}),
		...(Number.isFinite(y) ? { y: Math.round(y) } : {}),
		width: Math.round(width),
		height: Math.round(height),
		...(r.maximized === true ? { maximized: true } : {}),
		...(r.fullScreen === true ? { fullScreen: true } : {}),
	};
}

/** Sanitizes an array of persisted `WindowSnapshot`s, falling back unknown hosts to local. */
export function cleanWindows(raw: unknown, hosts: string[]): WindowSnapshot[] {
	if (!Array.isArray(raw)) return [];
	const out: WindowSnapshot[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const r = item as Record<string, unknown>;
		const bounds = cleanBounds(r.bounds);
		const rawHost = typeof r.host === "string" && r.host ? r.host : undefined;
		const hostKnown = !rawHost || hosts.includes(rawHost);
		const host = hostKnown ? rawHost : undefined;
		let layout = cleanWindowLayout(r.layout);
		if (layout && !hostKnown) {
			// Host was removed since last save: keep chrome layout, drop stale remote tabs and host-specific state.
			const settings = layout.settings?.section ? { section: layout.settings.section } : undefined;
			layout = {
				...layout,
				host: undefined,
				tabs: [],
				active: 0,
				activeItem: undefined,
				noTab: false,
				dock: undefined,
				codeFiles: undefined,
				settings,
				scroll: undefined,
			};
		}
		out.push({ ...(bounds ? { bounds } : {}), ...(host ? { host } : {}), ...(layout ? { layout } : {}) });
		if (out.length >= MAX_WINDOWS) break;
	}
	return out;
}

/** A whole path of any system, of a length that one can have. */
const isWholePath = (path: unknown): path is string => typeof path === "string" && path.length <= 4096 && /^(?:\/|[A-Za-z]:[\\/]|\\\\)[^\0]*$/.test(path);

/** Sanitizes a single attachment carried in a transferred draft. */
function cleanAttachment(raw: unknown): WindowAttachment | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const a = raw as Record<string, unknown>;
	const size = Number(a.size);
	if (typeof a.name !== "string" || typeof a.data !== "string" || !Number.isFinite(size) || size < 0) return undefined;
	if (a.path !== undefined && !isWholePath(a.path)) return undefined;
	return {
		name: a.name,
		size: Math.round(size),
		data: a.data,
		...(typeof a.preview === "string" ? { preview: a.preview } : {}),
		...(a.path !== undefined ? { path: a.path } : {}),
	};
}

/** Sanitizes a single quote carried in a transferred draft. */
function cleanQuote(raw: unknown): WindowQuote | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const q = raw as Record<string, unknown>;
	if (typeof q.id !== "number" || !Number.isFinite(q.id) || typeof q.tab !== "string" || typeof q.text !== "string") return undefined;
	const src = q.source;
	let source: WindowQuote["source"] | undefined;
	if (src === "letter" || src === "welcome") {
		source = src;
	} else if (src && typeof src === "object") {
		const s = src as Record<string, unknown>;
		if (Number.isSafeInteger(s.task) && (s.task as number) > 0 && isQuotePart(s.part)) {
			source = { task: s.task as number, part: s.part };
		}
	}
	// No source is a quote of text alone; one that is not a source is not a quote of ours.
	if (src !== undefined && !source) return undefined;
	return { id: q.id, tab: q.tab, text: q.text, ...(source ? { source } : {}) };
}

/** Sanitizes a transferred unsent draft from IPC. */
function cleanDraft(raw: unknown): WindowDraft | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const d = raw as Record<string, unknown>;
	if (typeof d.draft !== "string") return undefined;
	const attachments: WindowAttachment[] = [];
	if (Array.isArray(d.attachments)) {
		for (const item of d.attachments) {
			const clean = cleanAttachment(item);
			if (clean) attachments.push(clean);
			if (attachments.length >= MAX_DRAFT_ATTACHMENTS) break;
		}
	}
	let quotes: WindowQuote[] | undefined;
	if (Array.isArray(d.quotes)) {
		quotes = [];
		for (const item of d.quotes) {
			const clean = cleanQuote(item);
			if (clean) quotes.push(clean);
			if (quotes.length >= MAX_DRAFT_QUOTES) break;
		}
	}
	let references: SentReference[] | undefined;
	if (Array.isArray(d.references)) {
		const parsed = readReferences(d.references);
		if (Array.isArray(parsed) && parsed.length) references = parsed;
	}
	return {
		draft: d.draft,
		attachments,
		...(quotes !== undefined ? { quotes } : {}),
		...(references !== undefined ? { references } : {}),
	};
}

/** Sanitizes `NewWindowOptions` supplied over IPC (`pine:new-window`). */
export function cleanNewWindowOptions(raw: unknown): NewWindowOptions | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const out: NewWindowOptions = {};
	if (r.host === null) out.host = null;
	else if (typeof r.host === "string" && r.host) out.host = r.host;
	if (r.tab && typeof r.tab === "object" && !Array.isArray(r.tab)) {
		const t = r.tab as Record<string, unknown>;
		const agent = typeof t.agent === "string" ? t.agent : "";
		const session = typeof t.session === "string" ? t.session : "";
		if (agent && session) out.tab = { agent, session };
	}
	if (typeof r.moveFrom === "boolean") out.moveFrom = r.moveFrom;
	const draft = cleanDraft(r.draft);
	if (draft) out.draft = draft;
	return Object.keys(out).length > 0 ? out : undefined;
}

/** A conversation tab being dragged, as its window tells the main process when the drag starts (`pine:tab-drag`). */
export interface TabDrag {
	tab: WindowTabRef;
	/** The tab's unsent draft, which goes with it wherever it is dropped. */
	draft?: WindowDraft;
}

/** Sanitizes a `TabDrag` supplied over IPC. */
export function cleanTabDrag(raw: unknown): TabDrag | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const [tab] = cleanTabs([r.tab]);
	if (!tab) return undefined;
	const draft = cleanDraft(r.draft);
	return { tab, ...(draft ? { draft } : {}) };
}

/** How a tab drag ended, as its window tells the main process (`pine:tab-drag-end`). */
export interface TabDragEnd {
	/** Nothing took the drop: the tab may have been let go outside every window. */
	outside: boolean;
	/** The tab was the window's only one: the window itself moves there instead of a new one opening. */
	alone: boolean;
	/** Where the drag ended on the screen, as the page saw it. Only a window that is never shown (the tests') goes by it. */
	x?: number;
	y?: number;
}

/** Sanitizes a `TabDragEnd` supplied over IPC. */
export function cleanTabDragEnd(raw: unknown): TabDragEnd {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const coord = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100_000 ? Math.round(v) : undefined);
	const x = coord(r.x);
	const y = coord(r.y);
	return { outside: r.outside === true, alone: r.alone === true, ...(x !== undefined && y !== undefined ? { x, y } : {}) };
}

type Rect = { x: number; y: number; width: number; height: number };

/** Whether a point of the screen lies inside a rectangle. */
export function insideRect(point: { x: number; y: number }, r: Rect): boolean {
	return point.x >= r.x && point.x < r.x + r.width && point.y >= r.y && point.y < r.y + r.height;
}

/** Where the pointer lies in a window torn off by its tab: on the tab row, a little in from the left, as if the tab had been picked up there. */
export const TEAR_OFF_GRIP = { x: 140, y: 22 };

/** The bounds of a window torn off at `point`: the size of the window it came from, the pointer on its tab row, inside `workArea`. */
export function tearOffBounds(point: { x: number; y: number }, size: { width: number; height: number }, workArea: Rect): Rect {
	const width = Math.min(size.width, workArea.width);
	const height = Math.min(size.height, workArea.height);
	const x = Math.max(workArea.x, Math.min(point.x - TEAR_OFF_GRIP.x, workArea.x + workArea.width - width));
	const y = Math.max(workArea.y, Math.min(point.y - TEAR_OFF_GRIP.y, workArea.y + workArea.height - height));
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Ensures restored window bounds have enough visible area on at least one display workArea; clamps to the first workArea if off-screen. */
export function fitBounds(bounds: WindowBounds, workAreas: Rect[]): WindowBounds {
	if (!workAreas.length || bounds.x === undefined || bounds.y === undefined) return bounds;
	const visible = workAreas.some((wa) => {
		const ix = Math.max(0, Math.min(bounds.x! + bounds.width, wa.x + wa.width) - Math.max(bounds.x!, wa.x));
		const iy = Math.max(0, Math.min(bounds.y! + bounds.height, wa.y + wa.height) - Math.max(bounds.y!, wa.y));
		return ix >= Math.min(100, bounds.width) && iy >= Math.min(60, bounds.height);
	});
	if (visible) return bounds;
	const wa = workAreas[0];
	const width = Math.min(bounds.width, wa.width);
	const height = Math.min(bounds.height, wa.height);
	const x = Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - width));
	const y = Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - height));
	return { ...bounds, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Offset in pixels for cascading a new window from an existing window. */
export const CASCADE_STEP = 24;

/** Computes cascaded bounds offset by (+24, +24) from `anchor`, clamped to `workArea`. */
export function cascadeBounds(
	anchor: { x: number; y: number; width: number; height: number },
	workArea: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
	const width = Math.min(anchor.width, workArea.width);
	const height = Math.min(anchor.height, workArea.height);
	const maxX = workArea.x + Math.max(0, workArea.width - width);
	const maxY = workArea.y + Math.max(0, workArea.height - height);
	let x = anchor.x + CASCADE_STEP;
	let y = anchor.y + CASCADE_STEP;
	if (x > maxX) x = workArea.x + Math.min(CASCADE_STEP, Math.max(0, workArea.width - width));
	if (y > maxY) y = workArea.y + Math.min(CASCADE_STEP, Math.max(0, workArea.height - height));
	x = Math.max(workArea.x, Math.min(x, maxX));
	y = Math.max(workArea.y, Math.min(y, maxY));
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}
