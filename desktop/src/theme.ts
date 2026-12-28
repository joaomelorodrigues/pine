// The window's colors. A theme is a VS Code color theme in the themes folder of pine's home, chosen
// with `ui.theme` in pine.json; the daemon resolves it into pine's color roles (src/theme-colors.ts
// in pine) and hands the app only those, as colors: `GET /themes`. Here they become the root
// element's variables, which index.css draws every color from, and `.dark` says whether the theme
// is dark (shadcn's `dark:` variants and the shadows follow it).
//
// The app's main process keeps the theme it was last given (prefs.json, `look`), so that the window
// opens in it before pine answers; it is made safe by `cleanLook` there and here.
//
// An agent can have a color of its own (`color` in its agent.json). Its avatar is drawn in it and
// nothing else: the window keeps the theme's colors whoever is in front.

import { cleanOpacity, isTranslucentMaterial, paneOpacityFor, type WindowAppearance, type WindowAppearanceSupport } from "../electron/window-appearance.ts";

/** A theme as the window draws it. */
export interface Look {
	id: string;
	name: string;
	kind: "dark" | "light";
	colors: Record<string, string>;
}

/** A theme as `GET /themes` lists it: its colors, or why the daemon cannot draw it. */
export type ThemeEntry = Look | { id: string; name: string; problem: string };

const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;

export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/**
 * A theme as it was sent or stored, made safe to draw: every name a role's (letters, digits and -), every
 * value a color as #rrggbb[aa] or a font style. What is not that at all is undefined (pine's default).
 * A value is never a string that CSS would read as more than a color.
 */
export function cleanLook(raw: unknown): Look | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || typeof r.name !== "string" || (r.kind !== "dark" && r.kind !== "light") || !r.colors || typeof r.colors !== "object") return undefined;
	const colors: Record<string, string> = {};
	for (const [k, v] of Object.entries(r.colors as Record<string, unknown>)) {
		if (!NAME.test(k) || typeof v !== "string") continue;
		if (k.endsWith("-style") ? v === "italic" || v === "normal" : COLOR.test(v)) colors[k] = v;
	}
	if (!colors.bg || !colors.text) return undefined;
	return { id: r.id.slice(0, 64), name: r.name.slice(0, 60), kind: r.kind, colors };
}

// ---- colors of an agent's own ------------------------------------------------------------------------

/**
 * The colors an agent can be given in one click on its settings page (the owner can also type any
 * other). Hues apart from each other and from pmndre's mint (#5de4c7), so that two agents are told
 * apart at a glance.
 */
export const AGENT_COLORS = [
	{ name: "Red", hex: "#d9534f" },
	{ name: "Coral", hex: "#e0805a" },
	{ name: "Amber", hex: "#d4a017" },
	{ name: "Olive", hex: "#8cb33a" },
	{ name: "Green", hex: "#4caf50" },
	{ name: "Blue", hex: "#4a7fd9" },
	{ name: "Indigo", hex: "#6a5acd" },
	{ name: "Violet", hex: "#a05ad0" },
	{ name: "Pink", hex: "#d65c9e" },
] as const;

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export const luminance = (hex: string) => {
	const [r, g, b] = channels(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
	return (x + 0.05) / (y + 0.05);
};

/** What is written on a color: white or a near-black, whichever reads better on it. */
export function onColor(hex: string): string {
	return contrast("#ffffff", hex) >= contrast("#141414", hex) ? "#ffffff" : "#141414";
}

// The renderer draws small labels on washes the editor theme doesn't have. Keep the theme's
// ink if it reads there. Otherwise move it just far enough toward black or white.
function mix(a: string, b: string, amount: number): string {
	const end = channels(b);
	return "#" + channels(a).map((v, i) => Math.round((v + (end[i] - v) * amount) * 255).toString(16).padStart(2, "0")).join("");
}

function readable(ink: string, fill: string, minimum = 4.5): string {
	const end = contrast("#ffffff", fill) > contrast("#000000", fill) ? "#ffffff" : "#000000";
	for (let i = 0; i < 20; i++) {
		const color = mix(ink, end, i / 20);
		if (contrast(color, fill) >= minimum) return color;
	}
	return end;
}

function controlColors(c: Look["colors"]): Record<string, string> {
	const roles: Record<string, string> = {};
	const raised = c.raised ?? c.bg;
	if (c.brand && c["on-accent"]) {
		roles["primary-foreground"] = readable(c["on-accent"], c.brand);
		roles["primary-ink"] = readable(c.brand, mix(raised, c.brand, 0.18));
	}
	if (c.add) {
		// Keep the action colour on the edge if no theme ink reads on a solid fill.
		const inks = [c["on-accent"], c.sunk, c.bg, c.surface, c.text, raised].filter(Boolean);
		const ink = inks.reduce((best, next) => contrast(next, c.add) > contrast(best, c.add) ? next : best);
		if (contrast(ink, c.add) >= 4.5) {
			roles["positive-on"] = ink;
			roles["positive-shift"] = contrast(ink, c.bg) > contrast(ink, c.text) ? c.bg : c.text;
		} else {
			roles["positive-fill"] = c.surface ?? c.bg;
			roles["positive-on"] = readable(c.text, c.surface ?? c.bg);
			roles["positive-edge"] = c.add;
			roles["positive-shift"] = raised;
		}
		roles["positive-ink"] = readable(c.add, mix(raised, c.add, 0.16));
	}
	if (c.bad) {
		const inks = [c["on-accent"], c.sunk, c.bg, c.text].filter(Boolean);
		const ink = inks.reduce((best, next) => (contrast(next, c.bad) > contrast(best, c.bad) ? next : best));
		roles["destructive-foreground"] = readable(ink, c.bad);
		roles["danger-ink"] = readable(c.bad, mix(raised, c.bad, 0.22));
	}
	if (c.warn) {
		roles["on-warn"] = readable(c.bg, c.warn);
		roles["warn-ink"] = readable(c.warn, mix(raised, c.warn, 0.16));
	}
	if (c.merged) roles["on-merged"] = readable(c.bg, c.merged);
	// Check the strongest neutral press, so the label and icon stay readable on hover too.
	const pressed = mix(raised, c.text, 0.26);
	roles["active-ink"] = readable(c.text, pressed);
	if (c.info) {
		roles["hunk-ink"] = readable(c.info, mix(raised, c.info, 0.11));
		roles["selection-mark"] = readable(c.info, pressed, 3);
	}
	if (c["text-muted"]) roles["muted-foreground"] = readable(c["text-muted"], raised);
	if (c.faint) roles["control-edge"] = readable(c.faint, raised, 3.5);
	return roles;
}

// ---- the root element -----------------------------------------------------------------------------------

let look: Look | undefined;
/** The variables the root element was given, to take away what the next drawing does not set. */
let set: string[] = [];

function draw(root: HTMLElement = document.documentElement): void {
	for (const name of set) root.style.removeProperty(name);
	set = [];
	const colors: Look["colors"] = look ? { ...look.colors, ...controlColors(look.colors) } : {};
	for (const [k, v] of Object.entries(colors)) {
		root.style.setProperty(`--${k}`, v);
		set.push(`--${k}`);
	}
	const dark = (look?.kind ?? "dark") === "dark";
	root.classList.toggle("dark", dark);
	root.dataset.theme = look?.id ?? "pmndre";
	// Dark themes whose sidebar (`--sunk`) sits near pure black (e.g. GitHub Dark's #010409)
	// have no luminance headroom below `--sunk` to recess darker; flag them for CSS wells.
	const sunk = colors.sunk?.slice(0, 7);
	if (dark && isHex(sunk) && luminance(sunk) < 0.005) root.dataset.sunkFloor = "true";
	else delete root.dataset.sunkFloor;
}

/** Draws the window in a theme, or in pine's default (index.css) with none. */
export function applyLook(next: Look | undefined): void {
	look = next;
	draw();
}

/**
 * Applies the desktop window's backdrop translucency and surface opacity to the root element.
 * When no backdrop is active (or outside the desktop app), removes `data-translucent` and
 * `--window-opacity` so every surface stays solid.
 */
export function applyAppearance(appearance: WindowAppearance | undefined, support: WindowAppearanceSupport | undefined, root: HTMLElement = document.documentElement): void {
	const active = Boolean(support && (support.live ? appearance && isTranslucentMaterial(appearance.material) : support.active));
	if (active) {
		const opacity = cleanOpacity(appearance?.opacity, 1);
		root.dataset.translucent = "true";
		root.style.setProperty("--window-opacity", String(opacity));
		root.style.setProperty("--pane-opacity", String(paneOpacityFor(opacity)));
	} else {
		delete root.dataset.translucent;
		root.style.removeProperty("--window-opacity");
		root.style.removeProperty("--pane-opacity");
	}
}

