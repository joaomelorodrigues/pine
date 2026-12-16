import { BUTTONS, TRACKPAD } from "./computer-input.ts";

/** Describe only the events that the selected player can deliver. */
export function inputFields(platform: string, mod: string) {
	const browser = platform === "browser";
	const trackpad = browser || platform === "darwin";
	const touch = browser || platform === "win32";
	const repeats = trackpad || touch;
	const origin = browser ? "visible page (CSS pixels)" : "last picture";
	const X = { type: "number", description: `Pixels from the left edge of the ${origin}` };
	const Y = { type: "number", description: `Pixels from the top edge of the ${origin}` };
	const BUTTON = { type: "string", enum: browser ? ["left", "middle", "right"] : BUTTONS, description: "Default left" };
	const HOLD = { type: "integer", minimum: 0, maximum: 10_000, description: "Milliseconds to hold before release or the start of a drag" };
	const COUNT = { type: "integer", minimum: 1, maximum: 3, description: "1, 2 or 3 clicks. Default 1" };
	const DURATION = { type: "integer", minimum: 1, maximum: 10_000, description: "Time for the motion in milliseconds" };
	const SCROLL = {
		direction: { type: "string", enum: ["up", "down", "left", "right"] },
		amount: { type: "integer", minimum: 1, maximum: trackpad ? 1000 : 100, description: "Up to 100 lines or ticks" },
		unit: { type: "string", enum: trackpad ? ["line", "tick", "pixel"] : ["line", "tick"], description: "Default 5 lines. Use tick for individual wheel notches (default 1)" },
	};
	const TEXT = { text: { type: "string", description: "The text to type" }, delayMs: { type: "integer", minimum: 0, maximum: 1000, description: "Extra milliseconds between characters. Try 60 for live search." } };
	const GESTURES = trackpad ? {
		magnification: { type: "number", minimum: -0.99, maximum: 4, description: "Pinch delta: 0.25 to zoom in, -0.25 to zoom out" },
		degrees: { type: "number", minimum: -720, maximum: 720, description: "Rotation in degrees, positive counterclockwise" },
	} : {};
	const TOUCH = touch ? {
		contacts: { type: "array", maxItems: 10, description: "All fingers touching the screen. Keep each id as you move. Omit it to lift that finger. End with [].",
			items: { type: "object", properties: { id: { type: "integer", minimum: 1, maximum: 10 }, x: X, y: Y }, required: ["id", "x", "y"], additionalProperties: false } },
	} : {};
	const PEN = trackpad || touch ? {
		pressure: { type: "number", minimum: 0, maximum: 1, description: "Start a pen stroke on left down. Change pressure or tilt on move steps." },
		tiltX: { type: "number", minimum: -1, maximum: 1 }, tiltY: { type: "number", minimum: -1, maximum: 1 },
	} : {};
	const KEY = { keys: { type: "string", description: `Example: ${mod}+a` }, holdMs: HOLD,
		...(repeats ? { repeatMs: { type: "integer", minimum: 10, maximum: 5000, description: "Repeat a held key every N milliseconds, without releasing it. Set holdMs longer than repeatMs." } } : {}),
		intervalMs: { type: "integer", minimum: 0, maximum: 5000, description: "Pause between shortcuts in milliseconds (default 32)" } };
	const steps = {
		type: "array", minItems: 1, maxItems: 256,
		description: browser
			? 'Start a path with move. Example: [{"type":"move","x":300,"y":200},{"type":"pinch","magnification":0.5}]. Use keyDown and keyUp for modifiers during a drag.'
			: 'Start with move before using a button or wheel. Up to 256 steps and 12 seconds. Example: [{"type":"key","keys":"f3"},{"type":"waitForChange","x":300,"y":300,"width":180,"height":70},{"type":"text","text":"Add Cube"}]. Use capture during a hold. Release all inputs before waitForChange.',
		items: { type: "object", required: ["type"], additionalProperties: false, properties: {
			type: { type: "string", enum: ["move", "moveBy", "down", "up", "click", "scroll", "keyDown", "keyUp", ...(repeats ? ["keyRepeat"] : []), "key", "text", "wait", "capture", "waitForChange", ...(trackpad ? TRACKPAD : []), ...(touch ? ["touch"] : []), ...(browser ? ["zoom"] : [])], description: "move takes x,y; moveBy takes dx,dy. Button and wheel steps use the last point. Use keys for a shortcut, key for a hold. A wait takes ms." },
			width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 },
			timeoutMs: { type: "integer", minimum: 500, maximum: 5000, description: "waitForChange: compare x,y,width,height with the start of this sequence or the previous check. Default 2000 ms." },
			x: X, y: Y, durationMs: DURATION, button: BUTTON, count: COUNT, ...GESTURES, ...PEN, ...TOUCH, ...SCROLL, ...KEY, ...TEXT,
			dx: { type: "number", description: "Horizontal distance, positive right" }, dy: { type: "number", description: "Vertical distance, positive down" },
			key: { type: "string", description: "One key for keyDown or keyUp, including modifiers like shift" },
			ms: { type: "integer", minimum: 1, maximum: 10_000, description: "Milliseconds for a wait step" },
			...(browser && {
				distance: { type: "integer", minimum: 1, maximum: 4000, description: "Swipe distance in CSS pixels (default 120). Direction follows the finger." },
				scale: { type: "number", minimum: 1, maximum: 5, description: "Zoom the visible page to this scale. Use 1 to reset." },
			}),
		} },
	};
	return { X, Y, BUTTON, HOLD, COUNT, DURATION, SCROLL, TEXT, KEY, steps };
}
