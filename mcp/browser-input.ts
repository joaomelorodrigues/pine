import { inputPlan, type InputEvent, type Point } from "./computer-input.ts";
import { inputFields } from "./input-schema.ts";
import { browserInputTools } from "../src/browser-input.ts";

export const BROWSER_INPUT = {
	name: "browser_input",
	description: "Combine shortcuts, holds, drags, pen strokes and touch gestures in the current page. Use move before a button, scroll, pinch, rotate, pan, swipe or smartZoom. Zoom takes an absolute scale. Pair down/up and keyDown/keyUp in one call. Use capture during a hold, or waitForChange after release. Up to 256 steps and 12 seconds. Search the manual for browser_input examples.",
	inputSchema: { type: "object", required: ["steps"], additionalProperties: false, properties: { steps: inputFields("browser", "ControlOrMeta").steps } },
};

// Translate the shared key names to Playwright's physical keys before sending any input.
const names: Record<string, string> = {
	cmd: "Meta", ctrl: "Control", alt: "Alt", shift: "Shift", rightcmd: "MetaRight", rightctrl: "ControlRight", rightalt: "AltRight", rightshift: "ShiftRight",
	"`": "Backquote", "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", ";": "Semicolon", "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash",
	return: "Enter", tab: "Tab", space: "Space", delete: "Backspace", forwarddelete: "Delete", escape: "Escape", left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown",
	home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown", insert: "Insert", menu: "ContextMenu", pause: "Pause", printscreen: "PrintScreen", scrolllock: "ScrollLock", numlock: "NumLock", capslock: "CapsLock",
	numpaddecimal: "NumpadDecimal", numpadenter: "NumpadEnter", numpadadd: "NumpadAdd", numpadsubtract: "NumpadSubtract", numpadmultiply: "NumpadMultiply", numpaddivide: "NumpadDivide",
};
function browserKey(key: string) {
	if (Object.hasOwn(names, key)) return names[key];
	if (/^f([1-9]|1[012])$/.test(key)) return key.toUpperCase();
	if (/^numpad\d$/.test(key)) return `Numpad${key.at(-1)}`;
	// Playwright treats a literal "s" as lowercase even with Shift held. KeyS respects it.
	if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
	if (/^[0-9]$/.test(key)) return `Digit${key}`;
	if (/^[!-~]$/.test(key)) return key;
	throw new Error(`The browser has no "${key}" key. Use a text step for literal characters.`);
}
/** Preserve Playwright's own key spelling (including case), but accept common modifier aliases. */
export function browserShortcut(key: string) {
	return key.replace(/(^|\+)(ctrl|control|cmd|command|meta|option|opt|alt|shift|controlormeta)(?=\+)/gi, (_, sep, name) => {
		const mod = name.toLowerCase();
		if (mod === "controlormeta") return sep + "ControlOrMeta";
		return sep + (mod === "ctrl" || mod === "control" ? "Control" : mod === "shift" ? "Shift" : ["alt", "opt", "option"].includes(mod) ? "Alt" : "Meta");
	});
}

function shortcuts(value: unknown) {
	if (typeof value !== "string") return value;
	return value.replace(/\bControlOrMeta\b/gi, process.platform === "darwin" ? "cmd" : "ctrl")
		.replace(/\bDelete\b/gi, "forwarddelete").replace(/\bKey([a-z])\b/gi, "$1").replace(/\bDigit(\d)\b/gi, "$1");
}

export function browserPlan(args: Record<string, any>, allowed: (tool: string) => boolean, images: boolean) {
	if (!args || Object.keys(args).some((key) => key !== "steps") || !Array.isArray(args.steps) || args.steps.length > 256) throw new Error("Give 1 to 256 steps for the current page.");
	for (const part of browserInputTools(args)) {
		if (!allowed(part)) throw new Error(`This sequence needs ${part}, which is not available.`);
		if (!images && part === "browser_take_screenshot") throw new Error("Screenshots are off. Omit capture and waitForChange.");
	}
	const steps = args.steps.map((s) => {
		if (s?.type === "key") return { ...s, keys: shortcuts(s.keys) };
		if (["keyDown", "keyUp", "keyRepeat"].includes(s?.type)) return { ...s, key: shortcuts(s.key) };
		return s;
	});
	const position = (x: unknown, y: unknown) => {
		if (typeof x !== "number" || typeof y !== "number" || !(x >= 0 && x < 20_000 && y >= 0 && y < 20_000)) throw new Error("Use x and y in the visible page, measured from the top left.");
		return { x, y };
	};
	const { events, checks } = inputPlan("browser_input", { steps }, "browser", position);
	for (const e of events) {
		if ("key" in e) e.key = browserKey(e.key);
		if ("button" in e && (e.button === "back" || e.button === "forward")) throw new Error("Use left, middle or right in the browser.");
	}
	return { events, checks };
}
export type BrowserPlan = ReturnType<typeof browserPlan>;

/** A swipe follows the finger. A pinch or rotation keeps its midpoint fixed. Fit the entire
 * path in the viewport before starting; a touch outside it can hit an unintended control. */
export function touchPath(e: Extract<InputEvent, { type: "pinch" | "rotate" | "swipe" }>, width: number, height: number) {
	const { x, y } = e;
	if (e.type === "swipe") {
		const d = e.distance!;
		const dx = e.direction === "left" ? -d : e.direction === "right" ? d : 0;
		const dy = e.direction === "up" ? -d : e.direction === "down" ? d : 0;
		if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) throw new Error("The swipe leaves the page. Shorten it or move its starting point.");
		return (t: number) => [{ id: 1, x: x + dx * t, y: y + dy * t }];
	}
	const radius = Math.min(96, x, width - x - 1, ...(e.type === "rotate" ? [y, height - y - 1] : []));
	if (radius < 12) throw new Error("Move the gesture farther from the edge of the page.");
	return (t: number) => {
		const angle = e.type === "rotate" ? -Math.PI * e.delta * t / 180 : 0;
		const r = e.type === "pinch" ? radius * (1 + t * e.delta) / Math.max(1, 1 + e.delta) : radius;
		const dx = r * Math.cos(angle), dy = r * Math.sin(angle);
		return [{ id: 1, x: x - dx, y: y - dy }, { id: 2, x: x + dx, y: y + dy }];
	};
}

export function validateViewport({ events, checks }: BrowserPlan, width: number, height: number) {
	const inside = (p: Point) => {
		if (p.x >= width || p.y >= height) throw new Error(`Point (${p.x}, ${p.y}) is outside the ${width} × ${height} page. Take a new screenshot.`);
	};
	for (const e of events) {
		if ("x" in e) inside(e);
		if (e.type === "touch") e.contacts.forEach(inside);
		if (e.type === "swipe" || e.type === "pinch" || e.type === "rotate") touchPath(e, width, height);
	}
	for (const c of checks) inside({ x: c.x + c.width - 1, y: c.y + c.height - 1 });
}
