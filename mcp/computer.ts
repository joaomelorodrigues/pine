// Bundled MCP server "computer": operate the apps on the owner's computer (macOS, Windows, Linux with X11).
//
// One tool set, two ways to work:
//
//   - A model that reads: app_snapshot gives a window as an outline taken from the accessibility
//     tree, in which every control that can be used has a reference; app_press, app_set_text and
//     app_menu act on references and menu names. Nothing has to be seen.
//   - A model that sees: app_screenshot gives a picture of a window or of the screen. Pointer
//     actions take positions in that picture, which are turned into points on the
//     screen here (a picture is smaller than a Retina window, and a second display has its own
//     place on the plane).
//   - For both: app_type and app_key use the keyboard, app_open starts or brings forward, apps lists.
//
// The work on the machine is done by a helper, computer.swift, that this server builds with
// `swiftc` on first use and keeps in pine's home. Why a compiled helper and not JXA through
// `osascript`: the accessibility API is a C API of out-parameters and CoreFoundation types that
// JXA's bridge reaches only in parts and unreliably; its other route, System Events, makes one
// Apple event per property (a window of a few hundred controls takes many seconds) and needs a
// third grant (Automation) on top. A small Swift program has neither problem, needs no dependency
// besides Apple's command line tools, which a Mac that has git already has, and one that has not
// is told what to install. The helper decides nothing: which app may be operated and what a
// result says is here.
//
// On Windows the helper is computer.cs, built with the C# compiler every Windows carries
// (src/csharp.ts), on UI Automation, SendInput and PrintWindow. On Linux it is
// computer-linux.py, run by the system's python3: AT-SPI for the outline, XTEST for input,
// xdotool for typing and focus, ImageMagick's `import` for pictures; X11 only, since under Wayland a program
// may neither see where another app's windows are nor send it keys. All three speak the same
// protocol. Windows and X11 cannot send keys to a process, only to the window in front: those
// helpers check before each piece of input that the app that was named is still in front, and
// under the position of a click, and stop when it is not ("moved").
//
// Who may use it is the daemon's business (src/agents.ts): only the owner's own conversations of
// an agent whose reach is the account get this server, and the owner is asked once per app in a
// conversation. What this server adds is that an action lands in the app that was named: a
// reference belongs to it, a position lies in one of its windows, and the helper checks focus.
// It does not click or type in the app pine itself runs in, nor in the Pine app wherever it runs: that
// is where pine's questions are answered. The Pine app may use a pine it did not start (one started
// in a terminal, or kept running after the app quit), and then it is no app pine runs in: it is
// known by its bundle id instead (`PINE_APP`).
//
// options: { images?, imageSize?, block?: string[] }
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import crypto, { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { type McpContent, type McpTool, onLines, options, serve } from "./lib.ts";
import { APP_LOOK, hasDesktop, WHOLE_SCREEN } from "../src/computer.ts";
import type { ComputerActivity, ComputerMode, ComputerPointer, ComputerState } from "../src/computer-view.ts";
import { buildCsharp, frameworkDir } from "../src/csharp.ts";
import { prebuilt } from "../src/prebuilt.ts";
import { buttonOf, type Checkpoint, inputPlan, integer, type Point, type System, typing } from "./computer-input.ts";
import { inputFields } from "./input-schema.ts";
export { modsFor, parseKeys, type System } from "./computer-input.ts";

export interface ComputerOptions {
	/** false: for a model that cannot see. app_screenshot and the tools that take positions in a picture are not offered. Default true. */
	images?: boolean;
	/** The longer side of a picture, in pixels. Default 1280. */
	imageSize?: number;
	/** Tools to leave out. */
	block?: string[];
	/** Set by pine, not by the owner: where the built helper is kept, in pine's home. */
	helperDir?: string;
	/** Set by pine, not by the owner: where the live preview loopback door details are written. */
	viewFile?: string;
	/** A program that speaks the helper's protocol, used instead of building one: a path, or a command with its arguments. For development and tests. */
	helper?: string | string[];
}

const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
	name,
	description,
	inputSchema: { type: "object", properties, required },
	...(APP_LOOK.includes(name) ? { annotations: { readOnlyHint: true } } : {}),
});

/** How the system is called in a sentence, and an app and a shortcut a model there knows. */
const WORDS: Record<string, { machine: string; app: string; opener: string; mod: string }> = {
	darwin: { machine: "Mac", app: "TextEdit", opener: "Safari", mod: "cmd" },
	win32: { machine: "computer", app: "Notepad", opener: "Notepad", mod: "ctrl" },
	linux: { machine: "computer", app: "gedit", opener: "Firefox", mod: "ctrl" },
};
const wordsFor = (platform: string) => WORDS[platform] ?? WORDS.linux;

/** The tools, in the words of the system they run on. Written for a small local model: short, concrete, one thing each. */
export function toolsFor(platform: string = process.platform) {
	const w = wordsFor(platform);
	const APP = { type: "string", description: `The app's name, as apps lists it. Example: ${w.app}` };
	const WINDOW = { type: "string", description: "Window number or part of its title, as listed by apps" };
	const BACKGROUND = { type: "boolean", description: "If true, stay in the background and error instead of taking focus on screen" };
	const { X, Y, BUTTON, HOLD, COUNT, DURATION, SCROLL, TEXT, KEY, steps } = inputFields(platform, w.mod);
	const MODIFIERS = { type: "array", items: { type: "string", enum: ["ctrl", "alt", "shift", "rightctrl", "rightalt", "rightshift", ...(platform === "darwin" ? ["cmd", "rightcmd", "fn"] : [])] }, description: "Hold these keys throughout the gesture" };
	return [
		tool("apps", `List the apps that are running on your owner's ${w.machine}, with their windows. Start here: it shows what is open and what each app is called.`),
		tool(
			"app_open",
			platform === "darwin" ? "Open an app in the background, or pass focus: true to bring a window to the front." : "Open an app or bring one of its windows to the front.",
			{ app: { type: "string", description: `The app's name. Example: ${w.opener}` }, window: WINDOW, ...(platform === "darwin" ? { focus: { type: "boolean", description: "Bring the app to the front (default false on Mac so single-app steering stays in the background)" } } : {}) },
			["app"],
		),
		tool(
			"app_snapshot",
			"Read a window as text with control references for app_press and app_set_text. For [ref=e12], use ref e12. Take a new snapshot after a change.",
			{ app: APP, window: { type: "string", description: "Which window, when the app has several: the window's number or a part of the title. Default: the front one" } },
			["app"],
		),
		tool("app_press", "Press a control by the control's reference from app_snapshot: a button, a checkbox, a link, a tab, a row of a list.", { app: APP, ref: { type: "string", description: "The reference from app_snapshot. Example: e12" }, background: BACKGROUND }, ["app", "ref"]),
		tool(
			"app_set_text",
			"Replace the contents of a field using its reference from app_snapshot. If the field needs Return to submit, press it with app_key afterwards.",
			{ app: APP, ref: { type: "string", description: "The reference from app_snapshot. Example: e12" }, text: { type: "string", description: "The text the field should hold" }, background: BACKGROUND },
			["app", "ref", "text"],
		),
		tool(
			"app_menu",
			'Pick an entry from an app\'s menu bar. Example: path "File > Save". Without path it lists the menus; with the name of a menu it lists what is in it.',
			{ app: APP, path: { type: "string", description: 'Menu names from the menu bar down, separated by " > ". Example: Format > Font > Bold' }, background: BACKGROUND },
			["app"],
		),
		tool(
			"app_screenshot",
			"Take a window picture before pointing or cropping, then use pixels from its top left. Omit app for a whole display. A crop takes a fresh picture and becomes the new coordinate system.",
			{ app: APP, window: WINDOW, screen: { type: "number", description: "Without app: which screen, when there are several. Default 1, the main one" },
				crop: { type: "object", required: ["x", "y", "width", "height"], additionalProperties: false, properties: {
					x: X, y: Y, width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 },
				} },
			},
		),
		tool("app_move", "Hover without clicking to keep the selection or target an editor before a shortcut.", { app: APP, x: X, y: Y, modifiers: MODIFIERS }, ["app", "x", "y"]),
		tool(
			"app_click",
			'Click in the last app_screenshot (count 2 for a double click, button "right" for a context menu). Use holdMs for a long press.',
			{ app: APP, x: X, y: Y, button: BUTTON, count: COUNT, modifiers: MODIFIERS, holdMs: HOLD, background: BACKGROUND },
			["app", "x", "y"],
		),
		tool(
			"app_drag",
			'Drag in the last app_screenshot (Blender: button "middle" to orbit, add modifiers ["shift"] to pan).',
			{ app: APP, x: X, y: Y, button: BUTTON, modifiers: MODIFIERS, durationMs: DURATION, holdMs: HOLD, to_x: { type: "number", description: "Where to let go: pixels from the left edge of the last picture" }, to_y: { type: "number", description: "Where to let go: pixels from the top edge of the last picture" } },
			["app", "x", "y", "to_x", "to_y"],
		),
		tool(
			"app_scroll",
			'Scroll at a point in the last app_screenshot (unit "tick" for individual wheel notches).',
			{ app: APP, x: X, y: Y, ...SCROLL, modifiers: MODIFIERS },
			["app", "x", "y", "direction"],
		),
		tool(
			"app_type",
			"Type literal text in the focused field (try delayMs 60 for live search). A line break presses Return. Check the result before submitting. For shortcuts and numeric transforms use app_key.",
			{ app: APP, ...TEXT, background: BACKGROUND },
			["app", "text"],
		),
		tool(
			"app_key",
			`Press keys or shortcuts in order ("${w.mod}+s", "shift+f4", "numpad1", "g x - 2 . 5 return"). Join modifiers with + and separate presses with spaces. Use app_move first if the shortcut acts under the pointer.`,
			{ app: APP, ...KEY },
			["app", "keys"],
		),
		tool(
			"app_input",
			`Combine holds, paths${platform === "darwin" ? ", pen, trackpad" : platform === "win32" ? ", pen, touch" : ""} and checks (start paths with move; find_tools: app_input). Pair down/up and keyDown/keyUp. Take a window screenshot before capture or waitForChange. Check the selection before the next edit. Search the manual for "app_input" for examples.`,
			{ app: APP, steps }, ["app", "steps"],
		),
	];
}
export const TOOLS = toolsFor();
/** What needs eyes: left out for a model that cannot see. */
export const PICTURE_TOOLS = ["app_screenshot", "app_move", "app_click", "app_drag", "app_scroll", "app_input"];

/** Where `hasDesktop` says there is a screen to work on; with a stand-in for the helper, wherever that runs. */
export const available = (o: Pick<ComputerOptions, "helper">, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env) => hasDesktop(platform, env) || Boolean(o.helper);

export function unavailable(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
	const end = "Tell your owner that; do not look for another way to click or type in apps.";
	if (platform === "linux" && (env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === "wayland")) {
		return `App control is not available here: this Linux desktop runs Wayland, and app control works with X11 only (on Ubuntu the session "Ubuntu on Xorg", chosen at the login screen). Under Wayland a program may not see other apps' windows or send them keys. ${end}`;
	}
	if (platform === "linux") return `App control is not available here: pine runs without a screen (no X11 display: DISPLAY is not set), so there are no apps to operate. It works when pine is started inside the owner's desktop session. ${end}`;
	return `App control is not available on this system (${platform}). It works on macOS, Windows and Linux with X11. ${end}`;
}

function enabledTools(o: ComputerOptions, platform: string) {
	const blocked = new Set(o.block);
	// A sequence must not offer a second route to a disabled action.
	if ([...PICTURE_TOOLS, "app_key", "app_type"].some((name) => blocked.has(name))) blocked.add("app_input");
	const tools = toolsFor(platform).filter((t) => !blocked.has(t.name) && (o.images !== false || !PICTURE_TOOLS.includes(t.name)));
	if (blocked.has("app_key")) for (const t of tools) delete t.inputSchema.properties.modifiers;
	return tools;
}

export function toolsOffered(o: ComputerOptions, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env) {
	return available(o, platform, env) ? enabledTools(o, platform) : [];
}

// ---- the outline ---------------------------------------------------------------------------------

export interface Node {
	role: string;
	subrole?: string;
	ref?: string;
	title?: string;
	desc?: string;
	help?: string;
	placeholder?: string;
	value?: string | number;
	/** How many characters of a long text were left out. */
	more?: number;
	disabled?: boolean;
	focused?: boolean;
	selected?: boolean;
	press?: boolean;
	edit?: boolean;
	children?: Node[];
}

const ROLES: Record<string, string> = {
	AXButton: "button", AXCheckBox: "checkbox", AXRadioButton: "radio button", AXPopUpButton: "pop-up button", AXMenuButton: "menu button", AXTextField: "text field",
	AXTextArea: "text area", AXStaticText: "text", AXImage: "image", AXLink: "link", AXGroup: "group", AXScrollArea: "scroll area", AXTable: "table", AXOutline: "list",
	AXRow: "row", AXCell: "cell", AXToolbar: "toolbar", AXTabGroup: "tabs", AXSlider: "slider", AXComboBox: "combo box", AXHeading: "heading", AXWebArea: "web page",
	AXList: "list", AXSheet: "dialog", AXSplitGroup: "group", AXDisclosureTriangle: "disclosure triangle", AXMenuItem: "menu entry", AXMenu: "menu", AXIncrementor: "stepper",
	AXProgressIndicator: "progress bar", AXBusyIndicator: "busy indicator", AXColorWell: "color well", AXDateField: "date field", AXPopover: "popover", AXWindow: "window",
};
const SUBROLES: Record<string, string> = {
	AXCloseButton: "close button", AXMinimizeButton: "minimize button", AXZoomButton: "zoom button", AXFullScreenButton: "full screen button", AXSearchField: "search field",
	AXSecureTextField: "password field", AXTabButton: "tab", AXDialog: "dialog", AXSystemDialog: "dialog", AXToggle: "switch", AXSwitch: "switch",
};

/** A role as a word a person would use. */
export function roleName(role = "", subrole = ""): string {
	return SUBROLES[subrole] ?? ROLES[role] ?? (role.replace(/^AX/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() || "thing");
}

/** Containers that say nothing by themselves: what is in them moves up a level. */
const FLAT = new Set(["AXGroup", "AXSplitGroup", "AXScrollArea", "AXLayoutArea", "AXCell", "AXUnknown", "AXGenericElement"]);
const TICKED = new Set(["AXCheckBox", "AXRadioButton"]);
const oneLine = (s: string, max: number) => {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max)}…` : t;
};
const quote = (s: string, max = 200) => `"${oneLine(s, max).replace(/"/g, "'")}"`;
/** What somebody would call a control: its role, and its name if it has one. */
const called = (n: { role?: string; subrole?: string; title?: string }) => `${roleName(n.role, n.subrole)}${n.title ? ` ${quote(n.title, 60)}` : ""}`;

/**
 * A window as an indented outline. Controls that can be used carry their reference; containers
 * without a name are left out and their content moves up, so that a small model reads a few
 * dozen lines and not the app's whole view hierarchy.
 */
export function outline(root: Node, limit = 24_000): string {
	const visit = (n: Node, parent: string): string[] => {
		const label = oneLine(n.title || n.desc || (n.role === "AXStaticText" ? String(n.value ?? "") : "") || (n.ref ? (n.help ?? "") : ""), 100_000);
		const parts = (n.children ?? []).map((c) => visit(c, label || parent)).filter((lines) => lines.length);
		const kids = parts.flat();
		if (n.role === "AXStaticText") {
			const text = String(n.value ?? n.title ?? n.desc ?? "");
			// A button's own caption, said again by the text inside it.
			if (!text.trim() || oneLine(text, 100_000) === parent) return kids;
			return text.includes("\n") || text.length > 200 ? ["- text:", ...block(text, n.more), ...kids] : [`- text ${quote(text)}`, ...kids];
		}
		const value = n.value !== undefined && !TICKED.has(n.role) ? n.value : undefined;
		if (!n.ref && !label && value === undefined) {
			// A container of one thing is that thing.
			if (FLAT.has(n.role) || parts.length <= 1) return kids;
		}
		const states = [
			...(TICKED.has(n.role) && n.value !== undefined ? [n.value === 1 ? "checked" : n.value === 2 ? "mixed" : "not checked"] : []),
			...(n.focused ? ["focused"] : []),
			...(n.selected ? ["selected"] : []),
			...(n.disabled && n.ref ? ["disabled"] : []),
			...(n.edit && value === undefined ? [n.placeholder ? `empty, shows ${quote(n.placeholder, 60)}` : "empty"] : []),
		];
		let head = `- ${roleName(n.role, n.subrole)}${label ? ` ${quote(label)}` : ""}${n.ref ? ` [ref=${n.ref}]` : ""}${states.length ? ` (${states.join(", ")})` : ""}`;
		const long = typeof value === "string" && (value.includes("\n") || value.length > 200);
		if (value !== undefined && !long && String(value) !== label) head += `: ${typeof value === "string" ? quote(value) : value}`;
		return [long ? `${head}, holds:` : head, ...(long ? block(String(value), n.more) : []), ...kids.map((l) => `  ${l}`)];
	};
	const block = (text: string, more?: number) => [...text.replace(/\n+$/, "").split("\n").map((l) => `    ${l}`), ...(more ? [`    [${more} more characters are not shown]`] : [])];
	const lines = (root.children ?? []).flatMap((c) => visit(c, oneLine(root.title ?? "", 100_000)));
	let out = "";
	for (let i = 0; i < lines.length; i++) {
		if (out.length + lines[i].length > limit) return `${out}[cut: ${lines.length - i} more lines. The window holds more than fits here; scroll it or open a smaller part, then take a new app_snapshot]`;
		out += `${lines[i]}\n`;
	}
	return out.trimEnd() || "(the window is empty)";
}

// ---- keys, windows, positions --------------------------------------------------------------------

export interface Win {
	index: number;
	ref: string;
	title: string;
	minimized?: boolean;
	main?: boolean;
	x?: number;
	y?: number;
	w?: number;
	h?: number;
}

const windowLine = (w: Win) => `${w.index} ${quote(w.title || "(no title)", 80)}${w.minimized ? " (minimized)" : ""}`;

/** The window somebody means: by number, or by a part of its title. Nothing asked for: none, and the helper takes the front one. */
export function pickWindow(windows: Win[], want: unknown): Win | undefined {
	if (want === undefined || want === null || String(want).trim() === "") return undefined;
	const text = String(want).trim();
	const found = /^\d+$/.test(text) ? windows.find((w) => w.index === Number(text)) : (windows.find((w) => w.title.toLowerCase() === text.toLowerCase()) ?? windows.find((w) => w.title.toLowerCase().includes(text.toLowerCase())));
	if (!found) throw new Error(windows.length ? `There is no window "${text}". The windows are: ${windows.map(windowLine).join(", ")}.` : "The app has no window open.");
	return found;
}

/** What a picture shows: its size in pixels, and the part of the screen it is a picture of, in screen points. */
export interface Picture {
	width: number;
	height: number;
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * A position in a picture as a point on the screen. The picture may be smaller than what it
 * shows (a Retina window has twice the pixels, and pictures are scaled down for the model), and
 * what it shows may lie anywhere on the plane of the displays, so both are a matter of ratio and offset.
 */
export function toScreen(p: Picture, px: number, py: number): { x: number; y: number } {
	const round = (n: number) => Math.round(n * 10) / 10;
	return { x: round(p.x + ((px + 0.5) * p.w) / p.width), y: round(p.y + ((py + 0.5) * p.h) / p.height) };
}

// ---- the server's logic --------------------------------------------------------------------------

export interface ComputerIo {
	/** Starts the helper. Rejects with a sentence for the agent when there is none to start. */
	launch(): Promise<ChildProcess>;
	/** A folder for pictures on their way to the model. */
	scratch: string;
	/** How long a call waits for the helper to be built before it says "try again", in milliseconds. */
	patience?: number;
	/** Clock for timing the brief steering pill; defaults to Date.now. */
	now?: () => number;
}

interface AppInfo {
	name: string;
	pid: number;
	bundle: string;
	host: boolean;
	front: boolean;
	launched?: boolean;
	windows?: Win[];
}

/**
 * The Pine app's bundle id: the packed app's (desktop/scripts/pack.mjs) and, with a suffix, the copy of
 * Electron a run from a checkout starts (desktop/scripts/dev-electron.mjs).
 */
export const PINE_APP = /^dev\.pine\.desktop(\.|$)/;
/**
 * The Pine app on Windows and Linux, where the helper says what program an app is by its path
 * (mcp/computer.cs, mcp/computer-linux.py): Pine.exe, and pine-desktop (desktop/scripts/pack.mjs).
 */
export const PINE_PROGRAM = /(^|[\\/])(pine\.exe|pine-desktop)$/i;

/** Where pine does not act: the app it runs in, and the Pine app wherever it runs. */
export const answersHere = (a: Pick<AppInfo, "host" | "bundle">) => a.host || PINE_APP.test(a.bundle ?? "") || PINE_PROGRAM.test(a.bundle ?? "");

class HelperError extends Error {
	code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

export const BUILDING = "pine is building the helper for app control. That happens once and takes about half a minute. Try again in a moment.";

/** What the agent is told when the system has not been told to let pine in. Plain words, and where to click. */
export function grantText(kind: "accessibility" | "screen", host: string | undefined, shown: boolean, system: System = "mac"): string {
	if (system === "windows") return "Windows did not let pine read that app's windows. Nothing was done. Tell your owner, and try again in a moment.";
	if (system === "linux") {
		return "This Linux desktop does not let pine read its apps: its accessibility service (AT-SPI) is not running or is switched off. Your owner switches it on once: in a terminal, gsettings set org.gnome.desktop.interface toolkit-accessibility true, then logs out and in again (or at least starts the app again). Nothing was done. Tell your owner this, and try again when they say it is done.";
	}
	const who = host ? `"${host}", the app pine runs in` : "the app pine runs in (the terminal app pine was started from)";
	if (kind === "accessibility") {
		return `macOS does not let pine operate apps yet. Your owner has to allow it, once: open System Settings > Privacy & Security > Accessibility and switch on ${who}.${shown ? " macOS has just put a window on their screen that leads there." : ""} Nothing was done. Tell your owner this, and try again when they say it is done.`;
	}
	return `macOS does not let pine take pictures of the screen yet. Your owner has to allow it, once: open System Settings > Privacy & Security > Screen & System Audio Recording (on older systems: Screen Recording) and switch on ${who}. macOS then wants that app quit and opened again, so pine has to be started again too.${shown ? " macOS has just put a window on their screen that leads there." : ""} Tell your owner this. Until then you can read windows with app_snapshot, which needs no picture.`;
}

type Result = string | McpContent[];

// Compare small, uncompressed RGB samples. Ignore small color shifts and isolated pixels.
function visiblyDifferent(a: Buffer, b: Buffer) {
	if (!a.length || a.length !== b.length || a.length % 3) throw new Error("The picture changed size during the check. Take another app_screenshot.");
	let changes = 0;
	const needed = Math.ceil(a.length / 300); // 1% of pixels
	for (let i = 0; i < a.length; i += 3) {
		if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) >= 18 && ++changes >= needed) return true;
	}
	return false;
}

/** How long the full-display steering glow lingers after the last takeover action, in milliseconds. */
export const GLOW_MS = 5500;
/** Brief centered pill text shown when a steering burst starts. */
export const GLOW_NOTICE_TEXT = "Pine is using your computer";
/** How long the centered pill stays visible before fading away, in milliseconds. */
export const GLOW_NOTICE_MS = 2800;

/** How long the live preview stays marked active between consecutive tool calls, in milliseconds. */
const LIVE_GRACE_MS = 8000;
/** How long without a UI frame poll before the live SCStream automatically stops. */
const STREAM_POLL_TTL_MS = 5000;

export interface ComputerView {
	state(): ComputerState;
	frame(): Promise<Buffer | undefined>;
	focus(): Promise<boolean>;
}

/**
 * The tools, on top of a helper that is started when the first one is used. Calls run one after
 * another: there is one mouse and one keyboard.
 */
export function computer(o: ComputerOptions, io: ComputerIo): { call(name: string, args: Record<string, any>, signal?: AbortSignal): Promise<Result>; view: ComputerView; close(): void } {
	let child: ChildProcess | undefined;
	let starting: Promise<ChildProcess> | undefined;
	/** Requests a helper has not answered yet, with the helper they were sent to. */
	const waiting = new Map<number, { to: ChildProcess; answer(msg: any): void }>();
	let ids = 0;
	/** The app pine runs in, the system the helper works on, and helper capabilities once asked for. */
	let facts: { host?: { name: string; pid: number }; system: System; capabilities: Set<string> } | undefined;
	/** The last picture the model was given, and what it showed. */
	type Region = Point & { w: number; h: number };
	type Shot = Picture & { pid?: number; app?: string; ref?: string; display?: number; dx: number; dy: number; windowW?: number; windowH?: number; region: Region; base: Region };
	let picture: Shot | undefined;
	/** macOS shows its own request once for each grant; after that it is the agent who says it. */
	const prompted = new Set<string>();
	const now = io.now ?? Date.now;
	let glowUntil = -Infinity;
	const enabled = new Set(enabledTools(o, process.platform).map((t) => t.name));
	let queue = Promise.resolve();
	let active: AbortSignal | undefined;
	let closed = false;

	// Live preview state shared with the daemon-only loopback door (when viewFile is configured).
	const liveFile = path.join(io.scratch, "live.jpg");
	type Box = { x: number; y: number; w: number; h: number };
	const live = {
		app: undefined as string | undefined,
		pid: undefined as number | undefined,
		windowRef: undefined as string | undefined,
		windowTitle: undefined as string | undefined,
		windowFrame: undefined as Box | undefined,
		mode: undefined as ComputerMode | undefined,
		inFlight: 0,
		activeUntil: 0,
		seq: 0,
		lastMtimeMs: 0,
		width: undefined as number | undefined,
		height: undefined as number | undefined,
		activity: undefined as ComputerActivity | undefined,
		streamActive: false,
		streamPid: undefined as number | undefined,
		streamRef: undefined as string | undefined,
		streamStarting: false,
		lastFramePollAt: 0,
		lastFallbackShotAt: 0,
		fallbackShooting: false,
	};
	const isLiveActive = () => !closed && (live.inFlight > 0 || now() < live.activeUntil);
	const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
	const syncLiveFile = (): boolean => {
		if (!o.viewFile) return false;
		try {
			const st = fs.statSync(liveFile);
			if (st.size > 3) {
				if (st.mtimeMs !== live.lastMtimeMs) {
					live.lastMtimeMs = st.mtimeMs;
					live.seq += 1;
				}
				return true;
			}
		} catch {
			// no frame yet
		}
		return false;
	};
	const writeLiveFrame = (bytes: Buffer, width?: number, height?: number) => {
		if (!o.viewFile) return;
		if (bytes.length <= 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
		const tmp = `${liveFile}.tmp`;
		try {
			fs.writeFileSync(tmp, bytes);
			fs.renameSync(tmp, liveFile);
			if (width && height) { live.width = width; live.height = height; }
			syncLiveFile();
		} catch {
			try { fs.rmSync(tmp, { force: true }); } catch {}
		}
	};
	const trackWindow = (w?: Win) => {
		if (!w) return;
		live.windowRef = w.ref;
		if (w.title) live.windowTitle = w.title;
		if (typeof w.x === "number" && typeof w.y === "number" && typeof w.w === "number" && typeof w.h === "number" && w.w > 0 && w.h > 0) {
			live.windowFrame = { x: w.x, y: w.y, w: w.w, h: w.h };
		}
	};
	const trackApp = (a: AppInfo, mode?: ComputerMode, w?: Win) => {
		if (live.pid !== a.pid) {
			live.pid = a.pid;
			live.windowRef = undefined;
			live.windowTitle = undefined;
			live.windowFrame = undefined;
		}
		live.app = a.name;
		if (mode) live.mode = mode;
		trackWindow(w);
	};
	const pointerFrom = (kind: ComputerPointer["kind"], hit?: { x: number; y: number; w?: number; h?: number }): ComputerPointer | undefined => {
		const wf = live.windowFrame;
		if (!hit || !wf || wf.w <= 0 || wf.h <= 0) return undefined;
		const cx = hit.w !== undefined ? hit.x + hit.w / 2 : hit.x;
		const cy = hit.h !== undefined ? hit.y + hit.h / 2 : hit.y;
		return { x: clamp01((cx - wf.x) / wf.w), y: clamp01((cy - wf.y) / wf.h), kind };
	};
	const noteActivity = (tool: string, label: string, mode: ComputerMode, pointer?: ComputerPointer) => {
		live.mode = mode;
		live.activeUntil = Math.max(live.activeUntil, now() + LIVE_GRACE_MS);
		live.activity = { at: now(), tool, label, mode, ...(pointer ? { pointer } : {}) };
	};
	const stopStream = () => {
		if (!live.streamActive && !live.streamStarting) return;
		live.streamActive = false;
		live.streamPid = undefined;
		live.streamRef = undefined;
		if (child && facts?.capabilities.has("stream")) {
			void ask("stream_stop", {}, 3000, true).catch(() => {});
		}
	};
	const ensureStream = () => {
		if (!o.viewFile || closed || !child || !live.pid) return;
		const activeNow = isLiveActive();
		const needSeed = !syncLiveFile();
		if (!activeNow && !needSeed) return;
		if (now() - live.lastFramePollAt > STREAM_POLL_TTL_MS) return;
		if (facts?.capabilities.has("stream")) {
			if (live.streamStarting) return;
			if (live.streamActive && live.streamPid === live.pid && live.streamRef === live.windowRef) return;
			live.streamStarting = true;
			const pid = live.pid, ref = live.windowRef;
			void ask("stream_start", { pid, ...(ref ? { ref } : {}), file: liveFile, edge: 960, fps: 4 }, 4000, true)
				.then((r) => {
					if (r?.streaming) {
						live.streamActive = activeNow;
						live.streamPid = pid;
						live.streamRef = (r.ref as string | undefined) ?? ref;
						if (r.title) live.windowTitle = String(r.title);
						if (typeof r.width === "number" && typeof r.height === "number") { live.width = r.width; live.height = r.height; }
						if (typeof r.wx === "number" && typeof r.wy === "number" && typeof r.ww === "number" && typeof r.wh === "number" && r.ww > 0 && r.wh > 0) {
							live.windowFrame = { x: r.wx, y: r.wy, w: r.ww, h: r.wh };
						}
						syncLiveFile();
						if (!activeNow) stopStream();
					} else {
						live.streamActive = false;
					}
				})
				.catch(() => { live.streamActive = false; })
				.finally(() => { live.streamStarting = false; });
			return;
		}
		// Fallback for helpers without SCStream (macOS < 14, Windows, X11): throttled window shot when idle between calls.
		if (live.fallbackShooting || live.inFlight > 0 || !live.windowRef || now() - live.lastFallbackShotAt < 750) return;
		live.fallbackShooting = true;
		live.lastFallbackShotAt = now();
		const pid = live.pid, ref = live.windowRef;
		void ask("shot", { pid, ref, edge: 960, area: 600_000, dir: io.scratch }, 4000, true)
			.then((r) => {
				if (r?.file) {
					try {
						const bytes = fs.readFileSync(r.file);
						writeLiveFrame(bytes, r.width, r.height);
					} finally {
						fs.rmSync(r.file, { force: true });
					}
				}
			})
			.catch(() => {})
			.finally(() => { live.fallbackShooting = false; });
	};
	const streamReaper = setInterval(() => {
		if (!live.streamActive) return;
		if (!isLiveActive() || now() - live.lastFramePollAt > STREAM_POLL_TTL_MS) stopStream();
	}, 2000);
	streamReaper.unref();

	const wire = (c: ChildProcess) => {
		let last = "";
		c.stderr?.on("data", (d) => (last = `${last}${d}`.slice(-600)));
		onLines(c.stdout!, (line) => {
			try {
				const msg = JSON.parse(line);
				waiting.get(msg.id)?.answer(msg);
			} catch {
				// not an answer
			}
		});
		c.stdin?.on("error", () => {});
		c.on("exit", () => {
			if (child === c) reset();
			const why = last.trim().split("\n").at(-1);
			// Only what was asked of this helper: a new one may be at work already.
			for (const w of [...waiting.values()]) if (w.to === c) w.answer({ ok: false, code: "ended", error: `pine's helper for app control stopped${why ? `: ${why.slice(0, 300)}` : ""}. Try once more.` });
		});
	};
	const start = (): Promise<ChildProcess> => {
		if (closed) return Promise.reject(new Error("App control has stopped."));
		if (child) return Promise.resolve(child);
		starting ??= io.launch().then((c) => {
			if (closed) {
				c.kill();
				throw new Error("App control has stopped.");
			}
			wire(c);
			child = c;
			return c;
		}).finally(() => (starting = undefined));
		// A call must not wait longer than a tool call may take. The build goes on, and the next call finds it done.
		let timer: NodeJS.Timeout;
		const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(BUILDING)), io.patience ?? 20_000)));
		return Promise.race([starting, late]).finally(() => clearTimeout(timer));
	};
	const reset = () => {
		child = undefined;
		facts = undefined;
		picture = undefined;
		glowUntil = -Infinity;
		live.streamActive = false;
		live.streamStarting = false;
	};
	const stop = () => {
		const c = child;
		reset();
		// Give the helper a chance to release held inputs before it exits.
		if (c) {
			c.stdin?.end();
			const kill = setTimeout(() => c.kill(), 1500).unref();
			c.once("exit", () => clearTimeout(kill));
		}
	};
	const ask = async (cmd: string, params: Record<string, unknown> = {}, ms = 20_000, background = false): Promise<any> => {
		if (!background) active?.throwIfAborted();
		const c = await start();
		if (!background) active?.throwIfAborted();
		return new Promise((resolve, reject) => {
			const id = ++ids;
			const timer = setTimeout(() => {
				waiting.delete(id);
				// Whatever it hangs on, a new helper does not.
				if (child === c) stop();
				reject(new Error("The app did not answer in time. It may be busy or showing a dialog. Look at it again (app_snapshot) before you go on."));
			}, ms);
			waiting.set(id, {
				to: c,
				answer(msg) {
					clearTimeout(timer);
					waiting.delete(id);
					if (msg.ok) resolve(msg);
					else reject(new HelperError(String(msg.code ?? "failed"), String(msg.error ?? "")));
				},
			});
			c.stdin!.write(`${JSON.stringify({ ...params, id, cmd })}\n`);
		});
	};

	const about = async () => {
		if (!facts) {
			const s = await ask("status");
			const caps = Array.isArray(s.capabilities) ? new Set<string>(s.capabilities.filter((x: unknown): x is string => typeof x === "string")) : new Set<string>();
			facts = { host: (s.host as { name: string; pid: number } | undefined) ?? undefined, system: s.system === "windows" || s.system === "linux" ? s.system : "mac", capabilities: caps };
		}
		return facts;
	};
	const hostApp = async () => (await about()).host;
	const system = async () => (await about()).system;
	const can = async (cap: string) => (await about()).capabilities.has(cap);
	/** A failure of the helper as a sentence the agent can act on. */
	const explain = async (e: unknown): Promise<Error> => {
		if (!(e instanceof HelperError)) return e instanceof Error ? e : new Error(String(e));
		if (e.code === "accessibility" || e.code === "screen") {
			let shown = false;
			let name: string | undefined;
			let on: System = "mac";
			try {
				name = (await hostApp())?.name;
				on = await system();
				// Only macOS has a window of its own that leads the owner to the switch.
				if (on === "mac" && !prompted.has(e.code)) {
					prompted.add(e.code);
					await ask("status", { ask: e.code });
					shown = true;
				}
			} catch {
				// the sentence below still says what to do
			}
			// A helper that was started before the owner allowed it does not see the grant: the next call starts a new one.
			stop();
			return new Error(grantText(e.code, name, shown, on));
		}
		if (e.code === "ended") return new Error(e.message);
		if (e.code === "gone") return new Error("That reference does not exist any more: the window has changed. Take a new app_snapshot and use the references from it.");
		if (e.code === "not_running") return new Error("The app is not running any more. Open it again with app_open.");
		if (e.code === "minimized") return new Error(`That window is put away in the ${(await system().catch(() => "mac")) === "mac" ? "Dock" : "taskbar (minimized)"}, so there is nothing to take a picture of. Bring the app to the front with app_open first.`);
		if (e.code === "moved") return new Error("Another window came to the front, or lies where the click was to land, so pine stopped: nothing more was typed or clicked. Your owner may be using the computer. Look at the app again (app_snapshot or app_screenshot) before you go on.");
		if (e.code === "elevated") return new Error("That app runs as administrator, and Windows does not let a program without those rights click or type in it. Nothing was done. Tell your owner: they can do this step themselves, or start pine as administrator.");
		if (e.code === "undescribed") return new Error(`That app does not describe its windows to pine: it has no accessibility support, or it was started before the accessibility service.${o.images === false ? "" : " Look at it with app_screenshot and act by position (app_click)."} Starting the app again can help.`);
		return new Error(e.message ? `${e.message[0].toUpperCase()}${e.message.slice(1)}${/[.!?]$/.test(e.message) ? "" : "."}` : "That did not work.");
	};

	const appName = (args: Record<string, any>) => {
		const name = typeof args.app === "string" ? args.app.trim() : "";
		if (!name) throw new Error("Say which app: app is the app's name, as apps lists it.");
		return name;
	};
	/** The running app a call names. `acting`: the call clicks, types or presses, which pine does not do in the app it runs in itself. */
	const find = async (args: Record<string, any>, acting: boolean): Promise<AppInfo> => {
		const name = appName(args);
		const a = await ask("find", { app: name });
		if (!a.running) throw new Error(`${name} is not running. Open it with app_open, or look at what is running with apps.`);
		if (acting && answersHere(a)) throw new Error(`${a.name} is ${a.host ? "the app pine itself runs in" : "the Pine app"}. pine does not click, type or press there: that is where your owner answers pine's questions. You can look at it (app_snapshot${o.images === false ? "" : ", app_screenshot"}). To run a command, use your own shell.`);
		return a;
	};
	const toFront = async (a: AppInfo, window?: string) => {
		const r = await ask("activate", { pid: a.pid, ...(window ? { ref: window } : {}) });
		if (!r.front) throw new Error(`${a.name} could not be brought to the front, so nothing was done in it. Another app may be holding the screen (a dialog, a full screen app). Tell your owner.`);
	};
	/** Lights up the full-display steering border on the display being operated, showing the brief centered pill when a new burst starts. Best-effort: older or stand-in helpers without it are ignored. */
	const glow = (target: { pid?: number; x?: number; y?: number; ms?: number }) => {
		const ms = target.ms ?? GLOW_MS;
		const t = now();
		const fresh = t >= glowUntil;
		glowUntil = Math.max(glowUntil, t + ms);
		return ask("glow", { ...target, ms, ...(fresh ? { text: GLOW_NOTICE_TEXT, noticeMs: GLOW_NOTICE_MS } : {}) }).catch(() => {});
	};
	/** That a point on the screen is in the app that was named, and what is there. If Pine's own floating window sits over the point, ask it to dodge once and re-check. */
	const landsIn = async (a: AppInfo, at: { x: number; y: number }, allPoints?: Array<{ x: number; y: number }>) => {
		let there = await ask("at", at);
		const matches = () => (there.pid !== undefined ? there.pid === a.pid : there.wpid === a.pid);
		if (!matches()) {
			const host = await hostApp().catch(() => undefined);
			const isPine = PINE_APP.test(String(there.bundle ?? "")) || PINE_APP.test(String(there.wbundle ?? "")) || (host?.pid !== undefined && (there.pid === host.pid || there.wpid === host.pid) && /^pine$/i.test(String(host.name ?? "")));
			if (isPine) {
				await ask("dodge", { points: allPoints?.length ? allPoints : [at] }).catch(() => {});
				await delay(120, undefined, { signal: active });
				there = await ask("at", at);
			}
		}
		if (matches()) return there.pid === a.pid ? (there as { role?: string; subrole?: string; title?: string }) : {};
		const other = there.name ?? there.wname;
		throw new Error(
			other
				? `At that position is ${other}, not ${a.name}, so nothing was done. Take a new app_screenshot to see where things are now. To act in ${other}, name it as app.`
				: `Nothing of ${a.name} is at that position, so nothing was done. Take a new app_screenshot to see where things are now.`,
		);
	};
	/** A position in the last picture as a point on the screen, in the app that was named. */
	const place = (a: AppInfo, px: unknown, py: unknown) => {
		if (!picture) throw new Error("x and y are positions in a picture, and you have not taken one yet. Take one with app_screenshot first. Without pictures, use app_snapshot and app_press.");
		if (typeof px !== "number" || typeof py !== "number" || !Number.isFinite(px) || !Number.isFinite(py)) throw new Error("x and y must be numbers: pixels in the last picture, from the top left corner.");
		if (px < 0 || py < 0 || px > picture.width - 1 || py > picture.height - 1) throw new Error(`That position is outside the last picture, which is ${picture.width} by ${picture.height} pixels: x goes from 0 to ${picture.width - 1}, y from 0 to ${picture.height - 1}.`);
		if (picture.pid !== undefined && picture.pid !== a.pid) throw new Error(`The last picture shows ${picture.app}, not ${a.name}. Take a picture of ${a.name} first (app_screenshot), then give positions in that.`);
		return { x: px, y: py };
	};
	const imageLimits = { edge: Math.max(320, Math.min(4000, Number(o.imageSize) || 1280)), area: 1_150_000 };
	const portion = (shot: Shot, x: number, y: number, width: number, height: number): Region => {
		const r = shot.region;
		return { x: r.x + x * r.w / shot.width, y: r.y + y * r.h / shot.height, w: width * r.w / shot.width, h: height * r.h / shot.height };
	};
	// Compile before taking focus. Re-read the window frame once after activation so all points
	// use one transform, even on a path with hundreds of samples. The helper guards each sample.
	const play = async (a: AppInfo, tool: string, args: Record<string, any>, fallback = false, frames?: McpContent[]) => {
		const plan = inputPlan(tool, args, await system(), fallback ? (x, y) => ({ x, y } as Point) : (x, y) => place(a, x, y));
		const visual = plan.captures > 0 || plan.checks.length > 0;
		const shot = !fallback && (plan.points.length || visual) ? picture : undefined;
		if (visual && (!shot?.ref || shot.pid !== a.pid)) throw new Error(`Take an app_screenshot of a window of ${a.name} first, not the whole display.`);
		if (!fallback) await toFront(a, shot?.ref);
		let shown: Picture | undefined = shot;
		if (shot?.ref) {
			const f = await ask("frame", { ref: shot.ref }).catch(() => { throw new Error("The window in the last picture is gone. Take a new app_screenshot."); });
			if ((shot.windowW !== undefined && Math.abs(f.w - shot.windowW) > 1) || (shot.windowH !== undefined && Math.abs(f.h - shot.windowH) > 1)) throw new Error("The window changed size. Take a new app_screenshot.");
			live.windowRef = shot.ref;
			live.windowFrame = { x: f.x, y: f.y, w: f.w, h: f.h };
			shown = { ...shot, x: f.x + shot.dx, y: f.y + shot.dy };
		}
		const screen = (p: Point) => shown ? toScreen(shown, p.x, p.y) : p;
		const points = plan.points.map(screen);
		let there: { role?: string; subrole?: string; title?: string } = {};
		for (const at of points) there = await landsIn(a, at, points);
		const events = plan.events.map((e) => {
			if (e.type === "touch") return { ...e, contacts: e.contacts.map((c) => ({ ...c, ...screen(c) })) };
			return "x" in e ? { ...e, ...screen(e) } : e;
		});
		if (!fallback) {
			trackApp(a, "foreground");
			const ptrKind: ComputerPointer["kind"] = tool === "app_move" ? "move" : tool === "app_drag" ? "drag" : "click";
			const label = tool === "app_key" ? `Pressing ${args.keys}` : tool === "app_move" ? "Moving pointer" : tool === "app_drag" ? "Dragging" : tool === "app_scroll" ? `Scrolling ${args.direction}` : tool === "app_input" ? "Running input sequence" : `Clicking in ${a.name}`;
			noteActivity(tool, label, "foreground", points[0] ? pointerFrom(ptrKind, points[0]) : undefined);
			ensureStream();
			await glow({ pid: a.pid, ...points[0], ms: GLOW_MS + plan.duration });
		}
		if (!visual || !shot || !shown) {
			await ask("input", { pid: a.pid, events });
			return there;
		}

		// Intermediate pictures are evidence, never new coordinate maps. Bind them to the
		// approved window, never a display or a caller-supplied PID, ref or directory.
		const dir = fs.mkdtempSync(path.join(io.scratch, "input-"));
		const target = { pid: a.pid, ref: shot.ref, dir, ...imageLimits };
		const left = shown.x - shot.region.x * shot.base.w, top = shown.y - shot.region.y * shot.base.h;
		const sample = async (c: Checkpoint) => {
			const crop = portion(shot, c.x, c.y, c.width, c.height);
			const r = await ask("shot", { ...target, sample: true, edge: 96, crop }, 4000);
			if (Math.abs(r.x - left) > 0.01 || Math.abs(r.y - top) > 0.01 || r.w !== shot.base.w || r.h !== shot.base.h || !r.crop) throw new Error("The window changed during the check. Take another app_screenshot.");
			const pixels = fs.readFileSync(r.file);
			fs.rmSync(r.file, { force: true });
			if (pixels.length !== r.width * r.height * 3) throw new Error("Could not compare the window pictures. Take another app_screenshot.");
			return pixels;
		};
		try {
			// Check every layout-dependent key before breaking the plan into balanced runs.
			if (plan.checks.length) await ask("validate", { ...target, events });
			let start = 0;
			for (const check of [...plan.checks, undefined]) {
				if (start === events.length) break;
				const before = check && await sample(check);
				const end = check?.end ?? events.length;
				const r = await ask("input", { ...target, events: events.slice(start, end) });
				start = end;
				for (const frame of r.frames ?? []) {
					const data = fs.readFileSync(frame.file).toString("base64");
					frames?.push({ type: "text", text: `During the gesture: ${frame.width} by ${frame.height}. Use app_screenshot for current positions.` }, { type: "image", data, mimeType: "image/jpeg" });
				}
				if (!check || !before) break;
				const until = performance.now() + check.timeoutMs;
				let previous: Buffer | undefined;
				for (;;) {
					await delay(60, undefined, { signal: active });
					const current = await sample(check);
					if (performance.now() > until) throw new Error(`Step ${check.step}: the region didn't change and settle in ${check.timeoutMs} ms. Stopped before later steps. Check the app before trying again.`);
					if (visiblyDifferent(before, current)) {
						if (previous && !visiblyDifferent(previous, current)) break;
						previous = current;
					} else previous = undefined;
				}
			}
			return there;
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	};
	const windowsOf = async (a: AppInfo): Promise<Win[]> => (await ask("windows", { pid: a.pid })).windows ?? [];
	const others = (all: Win[], shown?: Win) => {
		const rest = all.filter((w) => w.index !== shown?.index);
		return rest.length ? ` Other windows: ${rest.map(windowLine).join(", ")}.` : "";
	};

	const tools: Record<string, (args: Record<string, any>) => Promise<Result>> = {
		async apps() {
			const r = await ask("apps");
			const list: AppInfo[] = r.apps ?? [];
			const lines = [...list.filter((a) => a.front), ...list.filter((a) => !a.front)].map((a) => {
				const wins = a.windows;
				const marks = [a.front ? "in front" : "", a.host ? "pine runs in it" : PINE_APP.test(a.bundle ?? "") ? "the Pine app" : ""].filter(Boolean).join(", ");
				return `- ${a.name}${marks ? ` (${marks})` : ""}${wins === undefined ? "" : wins.length ? `: ${wins.length === 1 ? "window" : "windows"} ${wins.map(windowLine).join(", ")}` : ": no window"}`;
			});
			const screens: Array<{ index: number; w: number; h: number; main?: boolean }> = r.displays ?? [];
			const note = r.accessibility === false ? `\n\nThe windows are not listed: ${grantText("accessibility", (await hostApp())?.name, false, await system())}` : "";
			return `Running apps:\n${lines.join("\n") || "(none)"}${screens.length > 1 ? `\n\nScreens: ${screens.map((s) => `${s.index} (${s.w} by ${s.h}${s.main ? ", main" : ""})`).join(", ")}` : ""}${note}`;
		},

		async app_open(args) {
			const name = appName(args).replace(/\.app$/i, "");
			if (/[/\\]/.test(name)) throw new Error("Give the app's name, for example Safari, not a path to it.");
			const bgDefault = await can("background_open");
			const focus = args.focus === true || args.window !== undefined || !bgDefault;
			let a: AppInfo;
			try {
				a = await ask("open", { app: name, ...(!focus ? { background: true } : {}) }, 25_000);
			} catch (e) {
				if (e instanceof HelperError && e.code === "not_found") throw new Error(`No app called "${name}" was found on this ${(await system()) === "mac" ? "Mac" : "computer"}. apps lists what is running.`);
				throw e;
			}
			const was = a.launched ? "was opened" : "was already running";
			const all = await windowsOf(a).catch(() => undefined);
			const chosen = all ? (pickWindow(all, args.window) ?? all.find((x) => x.main && !x.minimized) ?? all.find((x) => !x.minimized) ?? all[0]) : undefined;
			if (focus) {
				try {
					const target = args.window === undefined ? undefined : pickWindow(all ?? (await windowsOf(a)), args.window);
					await toFront(a, target?.ref);
				} catch (e) {
					throw new Error(`${a.name} ${was}, but it could not be brought to the front. ${(await explain(e)).message}`);
				}
				if (!answersHere(a)) {
					trackApp(a, "foreground", chosen);
					noteActivity("app_open", `Opened ${a.name}`, "foreground");
					ensureStream();
					await glow({ pid: a.pid });
				}
			} else if (!answersHere(a)) {
				trackApp(a, "background", chosen);
				noteActivity("app_open", a.launched ? `Launched ${a.name} in background` : `Using ${a.name} in background`, "background");
				ensureStream();
			}
			const where = focus ? "and is in front" : "in the background";
			return `${a.name} ${was} ${where}${a.name.toLowerCase() === name.toLowerCase() ? "" : ` (you asked for "${name}"; in other calls either name works)`}.${all ? ` ${all.length ? `${all.length === 1 ? "Window" : "Windows"}: ${all.map(windowLine).join(", ")}` : "It has no window open"}.` : ""} Read a window with app_snapshot${o.images === false ? "" : ", or look at it with app_screenshot"}.`;
		},

		async app_snapshot(args) {
			const a = await find(args, false);
			const want = pickWindow(await windowsOf(a), args.window);
			const r = await ask("tree", { pid: a.pid, ...(want ? { window: want.index } : {}) });
			const all: Win[] = r.windows ?? [];
			if (!answersHere(a)) {
				trackApp(a, live.mode ?? "background", (r.window as Win | undefined) ?? want);
				noteActivity("app_snapshot", `Inspecting ${a.name}`, live.mode ?? "background");
				ensureStream();
			}
			if (!r.window || !r.root) return `${a.name} has no window open.${others(all)} The app's menu bar can still be used (app_menu), and app_open brings it to the front.`;
			const shown = r.window as Win;
			return `${a.name}, window ${windowLine(shown)}.${others(all, shown)}\nControls with [ref=...] can be used: app_press presses one, app_set_text writes into a text field.\n\n${outline(r.root)}${r.cut ? "\n[The window holds more controls than are listed here.]" : ""}`;
		},

		async app_press(args) {
			const a = await find(args, true);
			const ref = String(args.ref ?? "").trim().replace(/^\[?ref=|\]$/g, "");
			if (!ref) throw new Error("Say which control: ref is the control's reference from app_snapshot, for example e12.");
			const it = await ask("whose", { ref });
			if (it.pid !== a.pid) throw new Error(`The reference ${ref} is not a control of ${a.name}. Take an app_snapshot of ${a.name} and use a reference from it.`);
			const r = await ask("press", { ref });
			if (!r.done) {
				if (args.background === true) throw new Error(`The ${called(it)} in ${a.name} has no background accessibility action and needs a foreground click. Retry without background: true to bring ${a.name} to the front.`);
				// Nothing to press by name: click in its middle, as a person would.
				trackApp(a, "foreground");
				noteActivity("app_press", `Clicking ${called(it)}`, "foreground", pointerFrom("click", { x: r.x, y: r.y }));
				ensureStream();
				await toFront(a);
				await glow({ pid: a.pid, x: r.x, y: r.y });
				await play(a, "app_click", { x: r.x, y: r.y }, true);
				return `Clicked the ${called(it)} in ${a.name}. Take a new app_snapshot to see what changed.`;
			}
			trackApp(a, "background");
			noteActivity("app_press", `${r.selected ? "Selected" : "Pressed"} ${called(it)}`, "background", pointerFrom("press", r.frame));
			ensureStream();
			return `${r.selected ? "Selected" : "Pressed"} the ${called(it)} in ${a.name}.${r.unsure ? " The app has not answered yet, which often means a dialog has opened." : ""} Take a new app_snapshot to see what changed.`;
		},

		async app_set_text(args) {
			const a = await find(args, true);
			const ref = String(args.ref ?? "").trim().replace(/^\[?ref=|\]$/g, "");
			if (!ref) throw new Error("Say which field: ref is the field's reference from app_snapshot, for example e12.");
			if (typeof args.text !== "string") throw new Error("Say what to write: text is what the field should hold.");
			const it = await ask("whose", { ref });
			if (it.pid !== a.pid) throw new Error(`The reference ${ref} is not a control of ${a.name}. Take an app_snapshot of ${a.name} and use a reference from it.`);
			const r = await ask("set", { ref, text: args.text });
			if (!r.done) {
				if (args.background === true) throw new Error(`The ${called(it)} in ${a.name} cannot be edited in the background and needs keyboard input. Retry without background: true to bring ${a.name} to the front.`);
				// Check the typing budget before selecting text we can't replace directly.
				const duration = args.text ? typing(args.text, 0).duration : 0;
				if (duration > 20_000) throw new Error("This field needs keyboard input. Use app_type in shorter calls.");
				trackApp(a, "foreground");
				noteActivity("app_set_text", `Writing in ${called(it)}`, "foreground", pointerFrom("type", { x: r.x, y: r.y }));
				ensureStream();
				await toFront(a);
				await glow({ pid: a.pid, x: r.x, y: r.y, ms: GLOW_MS + duration });
				await play(a, "app_click", { x: r.x, y: r.y }, true);
				await play(a, "app_key", { keys: args.text ? "cmd+a" : "cmd+a delete" }, true);
				if (args.text) await ask("type", { text: args.text, pid: a.pid }, 25_000);
			} else {
				trackApp(a, "background");
				noteActivity("app_set_text", `Wrote in ${called(it)}`, "background", pointerFrom("type", r.frame));
				ensureStream();
			}
			return `The ${called(it)} in ${a.name} now holds ${quote(args.text, 80)}.`;
		},

		async app_menu(args) {
			const names = String(args.path ?? "").split(">").map((s) => s.trim()).filter(Boolean);
			// Looking into a menu changes nothing; picking from one is an action like any other.
			const a = await find(args, false);
			const isMac = (await system()) === "mac";
			const same = (title: string, name: string) => title.replace(/(…|\.\.\.)$/, "").trim().toLowerCase() === name.replace(/(…|\.\.\.)$/, "").trim().toLowerCase();
			const show = (items: any[]) => items.map((i) => `- ${i.title}${i.mark ? ` (${i.mark === "✓" ? "ticked" : i.mark})` : ""}${i.disabled ? " (not available now)" : ""}${i.submenu ? " >" : ""}${i.shortcut ? `   ${i.shortcut}` : ""}`).join("\n");
			const walkMenu = async () => {
				// On a Mac the first entry of the menu bar is the Apple menu, which belongs to the system.
				const bar: any[] = (await ask("menu", { pid: a.pid })).items ?? [];
				let items = isMac ? bar.slice(1) : bar;
				if (!names.length) return { items, entry: undefined as any, missing: undefined as { at: number; items: any[] } | undefined };
				let entry: any;
				for (let i = 0; i < names.length; i++) {
					entry = items.find((x) => same(x.title, names[i]));
					if (!entry) return { items, entry: undefined as any, missing: { at: i, items } };
					if (i < names.length - 1 || entry.submenu) {
						if (!entry.submenu) throw new Error(`"${names.slice(0, i + 1).join(" > ")}" is an entry, not a menu: there is nothing below it.`);
						items = (await ask("menu", { pid: a.pid, ref: entry.ref })).items ?? [];
					}
				}
				return { items, entry, missing: undefined as { at: number; items: any[] } | undefined };
			};
			let got = await walkMenu();
			if (!names.length) return `The menus of ${a.name}:\n${show(got.items) || "(none)"}\nGive path to look into one or to pick an entry. Example: path "File > Save".`;
			let broughtForward = false;
			// Background menus work for most Mac apps without focus; only bring forward if a submenu was empty or the item was greyed out while unfocused.
			const needsFocus = Boolean(got.missing || (got.entry && !got.entry.submenu && got.entry.disabled));
			if (needsFocus && !a.front && args.background !== true) {
				await toFront(a);
				broughtForward = true;
				got = await walkMenu();
			}
			if (got.missing) {
				const where = got.missing.at === 0 ? `the menu bar of ${a.name}` : `"${names.slice(0, got.missing.at).join(" > ")}"`;
				throw new Error(`There is no "${names[got.missing.at]}" in ${where}. There is:\n${show(got.missing.items) || "(nothing)"}`);
			}
			if (got.entry.submenu) return `"${names.join(" > ")}" in ${a.name} holds:\n${show(got.items) || "(nothing)"}`;
			if (got.entry.disabled) {
				if (args.background === true && !a.front) throw new Error(`"${names.join(" > ")}" in ${a.name} is greyed out while in the background. Retry without background: true to bring ${a.name} to the front.`);
				throw new Error(`"${names.join(" > ")}" is not available right now (it is greyed out). Something has to be selected or open first.`);
			}
			await find(args, true);
			const mode: ComputerMode = broughtForward ? "foreground" : "background";
			trackApp(a, mode);
			noteActivity("app_menu", `${names.join(" › ")}`, mode);
			if (broughtForward) await glow({ pid: a.pid });
			const r = await ask("press", { ref: got.entry.ref });
			// Menu actions often create or reveal a window (e.g. File > New Note, Window > Notes).
			const afterWins = await windowsOf(a).catch(() => undefined);
			if (afterWins?.length) trackWindow(afterWins.find((x) => x.main && !x.minimized) ?? afterWins.find((x) => !x.minimized) ?? afterWins[0]);
			ensureStream();
			return `Picked "${names.join(" > ")}" in ${a.name}.${r.unsure ? " The app has not answered yet, which often means a dialog has opened." : ""}`;
		},

		async app_screenshot(args) {
			// Crop a fresh capture before resizing. Coordinates refer to the previous picture,
			// which itself can be a crop, so compose fractions of the original capture.
			const prev = args.crop !== undefined ? picture : undefined;
			picture = undefined;
			let crop: Region | undefined;
			if (args.crop !== undefined) {
				if (!prev) throw new Error("Take an app_screenshot before asking for a crop.");
				const x = integer(args.crop?.x, "crop.x", 0, prev.width - 1), y = integer(args.crop?.y, "crop.y", 0, prev.height - 1);
				const w = integer(args.crop?.width, "crop.width", 1, prev.width - x), h = integer(args.crop?.height, "crop.height", 1, prev.height - y);
				crop = portion(prev, x, y, w, h);
			}
			const size = { ...imageLimits, dir: io.scratch, crop };
			const changed = new Error("The crop needs the same window or display at the same size. Take another full picture first.");
			let r: any;
			let what: string;
			let of: Pick<Shot, "pid" | "app" | "ref" | "display" | "windowW" | "windowH">;
			if (typeof args.app === "string" && args.app.trim()) {
				const a = await find(args, false);
				const all = await windowsOf(a);
				const w = pickWindow(all, args.window) ?? (prev ? all.find((x) => x.ref === prev.ref) : all.find((x) => x.main && !x.minimized) ?? all.find((x) => !x.minimized) ?? all[0]);
				if (prev && (prev.pid !== a.pid || !w || prev.ref !== w.ref)) throw changed;
				if (!w) throw new Error(`${a.name} has no window open, so there is nothing to take a picture of. app_open brings it to the front.`);
				const shoot = () => ask("shot", { ...size, pid: a.pid, ref: w.ref });
				try {
					r = await shoot();
				} catch (e) {
					if (!(e instanceof HelperError) || e.code !== "behind") throw e;
					// Something hangs over the window (a sheet, a bubble), so the picture is of that part of the
					// screen, and the screen shows the app only when the app is in front.
					await toFront(a, w.ref);
					r = await shoot();
				}
				what = `${a.name}, window ${windowLine(w)}${r.more ? ", and what is open over it" : ""}`;
				of = { pid: a.pid, app: a.name, ref: w.ref, windowW: w.w, windowH: w.h };
				if (!answersHere(a)) {
					trackApp(a, live.mode ?? "background", w);
					noteActivity("app_screenshot", `Viewing ${a.name}`, live.mode ?? "background");
				}
			} else {
				const display = args.screen === undefined ? prev?.display ?? 1 : Number(args.screen);
				if (prev && (prev.pid !== undefined || prev.display !== display)) throw changed;
				r = await ask("shot", { ...size, display });
				of = { display };
				what = `${WHOLE_SCREEN}${r.displays > 1 ? ` ${r.display} of ${r.displays}` : ""}`;
			}
			const base = { x: r.x - (r.wx ?? r.x), y: r.y - (r.wy ?? r.y), w: r.w, h: r.h };
			let bytes: Buffer;
			try {
				if (prev && (!r.crop || prev.base.x !== base.x || prev.base.y !== base.y || prev.base.w !== base.w || prev.base.h !== base.h)) throw changed;
				bytes = fs.readFileSync(r.file);
			} finally {
				fs.rmSync(r.file, { force: true });
			}
			// Seed the live preview immediately with full-window screenshots so the thumbnail appears without waiting for the first stream tick.
			if (of.pid !== undefined && !crop) {
				writeLiveFrame(bytes, r.width, r.height);
				ensureStream();
			}
			const region: Region = r.crop ?? { x: 0, y: 0, w: 1, h: 1 };
			const ox = region.x * base.w, oy = region.y * base.h;
			picture = { ...of, base, region, width: r.width, height: r.height, x: r.x + ox, y: r.y + oy, w: base.w * region.w, h: base.h * region.h, dx: base.x + ox, dy: base.y + oy };
			const x = Math.floor((r.cursorX - picture.x) * r.width / picture.w);
			const y = Math.floor((r.cursorY - picture.y) * r.height / picture.h);
			const cursor = x >= 0 && x < r.width && y >= 0 && y < r.height ? ` Pointer at ${x}, ${y}.` : "";
			const text = `Picture of ${what}${crop ? " (crop)" : ""}: ${r.width} by ${r.height} pixels. Pointer coordinates start at the top left (x from 0 to ${r.width - 1}, y from 0 to ${r.height - 1}).${cursor}`;
			return [{ type: "text", text }, { type: "image", data: bytes.toString("base64"), mimeType: bytes[0] === 0x89 ? "image/png" : "image/jpeg" }];
		},

		async app_move(args) {
			const a = await find(args, true);
			await play(a, "app_move", args);
			return `Moved the pointer to ${args.x}, ${args.y} in ${a.name} without clicking.`;
		},

		async app_click(args) {
			const a = await find(args, true);
			const button = buttonOf(args.button);
			const count = args.count ?? 1;
			const simple = button === "left" && count === 1 && !args.modifiers?.length && !args.holdMs;
			if (simple && (await can("ax_hit")) && picture?.pid === a.pid && picture.ref) {
				const pt = place(a, args.x, args.y);
				const f = await ask("frame", { ref: picture.ref }).catch(() => { throw new Error("The window in the last picture is gone. Take a new app_screenshot."); });
				if ((picture.windowW !== undefined && Math.abs(f.w - picture.windowW) > 1) || (picture.windowH !== undefined && Math.abs(f.h - picture.windowH) > 1)) throw new Error("The window changed size. Take a new app_screenshot.");
				live.windowRef = picture.ref;
				live.windowFrame = { x: f.x, y: f.y, w: f.w, h: f.h };
				const shown: Picture = { ...picture, x: f.x + picture.dx, y: f.y + picture.dy };
				const at = toScreen(shown, pt.x, pt.y);
				const hit = await ask("ax_hit", { pid: a.pid, ref: picture.ref, x: at.x, y: at.y });
				if (hit.done) {
					trackApp(a, "background");
					noteActivity("app_click", `Clicked ${called(hit)}`, "background", pointerFrom("click", hit.frame ?? at));
					ensureStream();
					return `Clicked the ${called(hit)} at ${args.x}, ${args.y} in ${a.name} (background). Take a new app_screenshot to see what changed.`;
				}
			}
			if (args.background === true) throw new Error(`Could not click at ${args.x}, ${args.y} in ${a.name} in the background (no accessible control there, or gesture needs the screen). Retry without background: true to bring ${a.name} to the front.`);
			const there = await play(a, "app_click", args);
			const verb = button !== "left" ? `${button[0].toUpperCase()}${button.slice(1)}-clicked` : args.count === 2 ? "Double-clicked" : args.count === 3 ? "Triple-clicked" : "Clicked";
			return `${verb}${there.role ? ` the ${called(there)}` : ""} at ${args.x}, ${args.y} in ${a.name}. Take a new app_screenshot to see what changed.`;
		},

		async app_drag(args) {
			const a = await find(args, true);
			await play(a, "app_drag", args);
			return `Dragged from ${args.x}, ${args.y} to ${args.to_x}, ${args.to_y} in ${a.name}. Take a new app_screenshot to see what changed.`;
		},

		async app_scroll(args) {
			const a = await find(args, true);
			await play(a, "app_scroll", args);
			const amount = args.amount ?? (args.unit === "tick" ? 1 : 5);
			return `Scrolled ${args.direction} by ${amount} ${args.unit ?? "line"}${amount === 1 ? "" : "s"} in ${a.name}. Take a new app_screenshot to see where you are.`;
		},

		async app_type(args) {
			const a = await find(args, true);
			if (typeof args.text !== "string" || !args.text) throw new Error("Say what to type: text is the text.");
			const { delayMs, count, duration } = typing(args.text, args.delayMs);
			if (args.delayMs === undefined && (await can("insert"))) {
				const r = await ask("insert", { pid: a.pid, text: args.text });
				if (r.done) {
					trackApp(a, "background");
					noteActivity("app_type", `Writing ${quote(args.text, 40)}`, "background", pointerFrom("type", r.frame));
					ensureStream();
					return `Typed ${count} character${count === 1 ? "" : "s"} into ${a.name} (background).`;
				}
			}
			if (args.background === true) throw new Error(`Could not type into ${a.name} in the background (no focused editable control accepted AXSelectedText). Focus a field or retry without background: true to bring ${a.name} to the front.`);
			if (duration > 20_000) throw new Error("That would take over 20 seconds. Split the text into shorter calls or use app_set_text.");
			trackApp(a, "foreground");
			noteActivity("app_type", `Typing ${quote(args.text, 40)}`, "foreground");
			ensureStream();
			await toFront(a);
			await glow({ pid: a.pid, ms: GLOW_MS + duration });
			await ask("type", { text: args.text, pid: a.pid, delayMs }, 25_000);
			return `Typed ${count} character${count === 1 ? "" : "s"} into ${a.name}.`;
		},

		async app_key(args) {
			const a = await find(args, true);
			await play(a, "app_key", args);
			return `Pressed ${args.keys} in ${a.name}.`;
		},

		async app_input(args) {
			const a = await find(args, true);
			const frames: McpContent[] = [];
			await play(a, "app_input", args, false, frames);
			const text = `Sent ${args.steps.length} input steps to ${a.name}. Check the result with app_screenshot before the next edit.`;
			return frames.length ? [{ type: "text", text }, ...frames] : text;
		},
	};

	const view: ComputerView = {
		state() {
			// Polling /state shows a UI is actively watching; kick off SCStream here too so /frame isn't deadlocked behind hasFrame.
			live.lastFramePollAt = now();
			ensureStream();
			const hasFrame = syncLiveFile();
			return {
				active: isLiveActive(),
				...(live.app ? { app: live.app } : {}),
				...(live.windowTitle ? { window: live.windowTitle } : {}),
				...(live.mode ? { mode: live.mode } : {}),
				hasFrame,
				seq: live.seq,
				...(live.width && live.height ? { width: live.width, height: live.height } : {}),
				...(live.activity ? { activity: live.activity } : {}),
			};
		},
		async frame() {
			live.lastFramePollAt = now();
			ensureStream();
			if (!syncLiveFile()) return undefined;
			try {
				const bytes = fs.readFileSync(liveFile);
				return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : undefined;
			} catch {
				return undefined;
			}
		},
		async focus() {
			if (!live.pid || closed) return false;
			try {
				const r = await ask("activate", { pid: live.pid, ...(live.windowRef ? { ref: live.windowRef } : {}) }, 10_000, true);
				return r?.front === true;
			} catch {
				return false;
			}
		},
	};

	return {
		call(name, args, signal) {
			const run = async () => {
				signal?.throwIfAborted();
				const fn = tools[name];
				if (!fn || !enabled.has(name)) throw new Error(`The tool ${name} is not available.`);
				if (o.block?.includes("app_key") && args?.modifiers?.length) throw new Error("Keyboard modifiers aren't available because app_key is disabled.");
				// Only the running call may interrupt the helper. Cancelling a queued call must
				// neither stop the gesture ahead of it nor run later when the queue drains.
				active = signal;
				signal?.addEventListener("abort", stop, { once: true });
				const tracks = name !== "apps" && (name !== "app_screenshot" || Boolean(args?.app));
				if (tracks) live.inFlight += 1;
				try {
					return await fn(args ?? {});
				} catch (e) {
					throw await explain(e);
				} finally {
					if (tracks) {
						live.inFlight = Math.max(0, live.inFlight - 1);
						if (live.app) live.activeUntil = Math.max(live.activeUntil, now() + LIVE_GRACE_MS);
					}
					signal?.removeEventListener("abort", stop);
					active = undefined;
				}
			};
			const next = queue.then(run);
			// The queue needs completion, not a copy of the last screenshot for the life of the session.
			queue = next.then(() => {}, () => {});
			return next;
		},
		view,
		close() {
			closed = true;
			clearInterval(streamReaper);
			stopStream();
			stop();
		},
	};
}

/** Loopback HTTP door for the daemon alone (mirrors startViewDoor in mcp/browser.ts). */
export async function startComputerDoor(view: ComputerView, file: string): Promise<{ port: number; token: string; close(): void }> {
	const token = crypto.randomBytes(32).toString("hex");
	const allowed = (said: string | undefined) => {
		const [a, b] = [Buffer.from(said ?? ""), Buffer.from(`Bearer ${token}`)];
		return a.length === b.length && crypto.timingSafeEqual(a, b);
	};
	const server = http.createServer(async (req, res) => {
		const json = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
		if (!allowed(req.headers.authorization) || req.headers.origin !== undefined) return json({ error: "not for you" }, 401);
		try {
			const at = `${req.method} ${(req.url ?? "").split("?")[0]}`;
			if (at === "GET /state") return json(view.state());
			if (at === "GET /frame") {
				const picture = await view.frame();
				return picture ? res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" }).end(picture) : res.writeHead(204).end();
			}
			if (at === "POST /focus") return json({ ok: await view.focus() });
			json({ error: "not found" }, 404);
		} catch (e) {
			json({ error: e instanceof Error ? e.message : String(e) }, 400);
		}
	});
	const port = await new Promise<number>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			resolve(typeof addr === "object" && addr ? addr.port : 0);
		});
	});
	const tmp = `${file}.${process.pid}.tmp`;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(tmp, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (e) {
		server.close();
		server.closeAllConnections();
		fs.rmSync(tmp, { force: true });
		throw e;
	}
	return {
		port,
		token,
		close() {
			server.close();
			server.closeAllConnections();
			try {
				const cur = JSON.parse(fs.readFileSync(file, "utf8"));
				if (cur?.port === port && cur?.token === token) fs.rmSync(file, { force: true });
			} catch {
				// already gone or replaced
			}
		},
	};
}

// ---- the helper ----------------------------------------------------------------------------------

export const HELPER_SOURCE = path.join(import.meta.dirname, "computer.swift");

export const NO_COMPILER =
	"App control needs Apple's command line developer tools, once, to build the app control helper, and they are not installed on this Mac. Your owner installs them by typing this into a terminal: xcode-select --install (macOS then shows a window to confirm; it takes a few minutes). Tell your owner this, and try again when they say it is done.";

type Run = (file: string, args: string[], ms: number) => Promise<{ code: number; stdout: string; stderr: string }>;

const runProgram: Run = (file, args, ms) =>
	new Promise((resolve) => {
		execFile(file, args, { timeout: ms, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0, stdout: String(stdout), stderr: String(stderr) || (err ? err.message : "") }));
	});

/**
 * The helper as a program: built from its source the first time, then found again by the
 * source's hash, so an update of pine builds a new one. Rejects with a sentence for the agent.
 */
export async function buildHelper(dir: string, source: string = HELPER_SOURCE, run: Run = runProgram): Promise<string> {
	const file = path.join(dir, `pine-computer-${createHash("sha256").update(fs.readFileSync(source)).digest("hex").slice(0, 12)}`);
	// The Pine app carries it built (src/prebuilt.ts): then nothing is compiled here.
	const carried = prebuilt(source, path.basename(file));
	if (carried) return carried;
	if (fs.existsSync(file)) return file;
	// /usr/bin/swiftc exists on every Mac, but without the tools it only opens a window that offers to install them.
	const tools = await run("/usr/bin/xcode-select", ["-p"], 10_000);
	if (tools.code !== 0 || !fs.existsSync(tools.stdout.trim())) throw new Error(NO_COMPILER);
	fs.mkdirSync(dir, { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	const built = await run("/usr/bin/swiftc", ["-swift-version", "5", "-O", "-o", tmp, source], 300_000);
	if (built.code !== 0 || !fs.existsSync(tmp)) {
		fs.rmSync(tmp, { force: true });
		const why = built.stderr.split("\n").filter((l) => /error/i.test(l)).slice(0, 3).join(" | ") || built.stderr.trim().split("\n").slice(-2).join(" | ");
		throw new Error(`pine could not build the helper for app control (${why.slice(0, 500) || "the compiler gave no reason"}). Tell your owner: Apple's command line developer tools may be missing a part or need an update; "xcode-select --install" in a terminal installs them.`);
	}
	// Whole or not at all: another conversation may be starting the same program at this moment.
	fs.renameSync(tmp, file);
	for (const old of fs.readdirSync(dir)) if (old.startsWith("pine-computer-") && path.join(dir, old) !== file && !old.endsWith(".tmp")) fs.rmSync(path.join(dir, old), { force: true });
	return file;
}

// ---- the helpers of Windows and Linux -----------------------------------------------------------

export const WINDOWS_SOURCE = path.join(import.meta.dirname, "computer.cs");
export const LINUX_SOURCE = path.join(import.meta.dirname, "computer-linux.py");

/** The assemblies of .NET Framework the Windows helper uses. WPF's lie in a folder of their own beside the compiler, or only in the assembly cache. */
const WINDOWS_ASSEMBLIES = ["UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll", "System.Drawing.dll", "System.Windows.Forms.dll", "System.Web.Extensions.dll"];

/** Each assembly as a path where one is found, else by its name, which the compiler looks up beside itself. */
export function windowsReferences(framework: string | undefined = frameworkDir(), windir: string = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", exists: (f: string) => boolean = fs.existsSync, list: (d: string) => string[] = (d) => fs.readdirSync(d)): string[] {
	return WINDOWS_ASSEMBLIES.map((dll) => {
		const near = framework ? [path.join(framework, dll), path.join(framework, "WPF", dll)] : [];
		const found = near.find(exists);
		if (found) return found;
		// The global assembly cache: GAC_MSIL\<name>\v4.0_4.0.0.0__<token>\<name>.dll
		const gac = path.join(windir, "Microsoft.NET", "assembly", "GAC_MSIL", dll.replace(/\.dll$/, ""));
		try {
			for (const v of list(gac).filter((d) => d.startsWith("v4.0_")).sort().reverse()) if (exists(path.join(gac, v, dll))) return path.join(gac, v, dll);
		} catch {
			// not there: by name
		}
		return dll;
	});
}

/** The Windows helper as a program: carried built, built before, or built now with the compiler Windows has. */
export function windowsHelper(build: typeof buildCsharp = buildCsharp): Promise<string> {
	return new Promise((resolve, reject) => {
		// The compiler is waited for in this process: not before the server has answered pi's first request.
		setImmediate(() => {
			try {
				resolve(build(WINDOWS_SOURCE, "pine-computer", "app control", windowsReferences()));
			} catch (e) {
				reject(e);
			}
		});
	});
}

/** What the Linux helper runs on, by absolute path: never a program found on a PATH that an agent could have written into. */
export const LINUX_TOOLS = { python: "/usr/bin/python3", xdotool: "/usr/bin/xdotool", import: "/usr/bin/import" };
export const LINUX_PACKAGES = "python3-pyatspi python3-xlib xdotool imagemagick";

export function linuxMissing(what: string[]): string {
	return `App control on Linux needs a few programs that are not installed on this computer (${what.join(", ")}). Your owner installs them once by typing this into a terminal: sudo apt install ${LINUX_PACKAGES} (on Fedora: sudo dnf install python3-pyatspi python3-xlib xdotool ImageMagick). Tell your owner this, and try again when they say it is done.`;
}

/**
 * The Linux helper's command line, after a look that what it needs is there. python3 runs it
 * isolated (-I): no module from the working folder or from PYTHONPATH is loaded with it.
 */
export async function linuxHelper(run: Run = runProgram, exists: (f: string) => boolean = fs.existsSync): Promise<string[]> {
	const missing: string[] = [];
	if (!exists(LINUX_TOOLS.python)) missing.push("python3");
	else {
		const modules = await run(LINUX_TOOLS.python, ["-I", "-c", "import gi; gi.require_version('Atspi', '2.0'); from gi.repository import Atspi; import Xlib.display"], 20_000);
		if (modules.code !== 0) missing.push(/Xlib/.test(modules.stderr) ? "python3-xlib" : "python3-pyatspi");
	}
	if (!exists(LINUX_TOOLS.xdotool)) missing.push("xdotool");
	if (!exists(LINUX_TOOLS.import)) missing.push("imagemagick");
	if (missing.length) throw new Error(linuxMissing(missing));
	return [LINUX_TOOLS.python, "-I", LINUX_SOURCE];
}

if (import.meta.main) {
	const o = options<ComputerOptions>();
	if (!available(o)) {
		serve({ name: "pine-computer", version: "1.0.0", instructions: unavailable() }, [], () => unavailable());
	} else {
		const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pine-computer-"));
		const dir = o.helperDir ?? path.join(os.homedir(), "Library", "Caches", "pine-computer");
		let built: Promise<string[]> | undefined;
		const make = (): Promise<string[]> => (process.platform === "win32" ? windowsHelper().then((f) => [f]) : process.platform === "linux" ? linuxHelper() : buildHelper(dir).then((f) => [f]));
		const program = () => (built ??= make().catch((e) => ((built = undefined), Promise.reject(e))));
		const server = computer(o, {
			scratch,
			launch: async () => {
				const cmd = o.helper ? (Array.isArray(o.helper) ? o.helper : [o.helper]) : await program();
				const child = spawn(cmd[0], cmd.slice(1), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
				return new Promise<ChildProcess>((resolve, reject) => {
					child.once("spawn", () => resolve(child));
					child.once("error", (e) => reject(new Error(`pine's helper for app control could not be started (${e.message}). Tell your owner.`)));
				});
			},
		});
		// Built while the conversation is still about something else, so that the first call does not wait for it.
		if (!o.helper) program().catch(() => {});
		let door: { close(): void } | undefined;
		if (o.viewFile) startComputerDoor(server.view, o.viewFile).then((d) => { door = d; }).catch(() => {});
		// However this process ends, the helper ends with it and no picture is left behind.
		process.on("exit", () => {
			door?.close();
			server.close();
			fs.rmSync(scratch, { recursive: true, force: true });
		});
		process.on("SIGTERM", () => process.exit(0));
		process.on("SIGINT", () => process.exit(0));
		serve(
			{ name: "pine-computer", version: "1.0.0" },
			toolsOffered(o).map((t): McpTool => ({ ...t, handler: (args, signal) => server.call(t.name, args, signal) })),
		);
	}
}
