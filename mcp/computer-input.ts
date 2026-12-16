// Shared by app_input and browser_input. Only these events (never caller-supplied objects)
// cross the playback boundary. No key, button or finger stays down between sequences.
export type System = "mac" | "windows" | "linux";
export type Point = { x: number; y: number };
export const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
type Button = typeof BUTTONS[number];
type Pen = { pressure: number; tiltX: number; tiltY: number };
type Contact = Point & { id: number; phase: "down" | "move" | "up" };
export type InputEvent =
	| { type: "touch"; contacts: Contact[] }
	| ({ type: "move"; pen?: Pen } & Point)
	| ({ type: "down" | "up"; button: Button; count: number; pen?: Pen } & Point)
	| ({ type: "scroll"; dx: number; dy: number; unit: "line" | "tick" | "pixel" } & Point)
	| ({ type: "pinch" | "rotate"; delta: number; ms: number } & Point)
	| ({ type: "swipe"; direction: string; distance?: number; ms?: number } & Point)
	| { type: "zoom"; scale: number }
	| ({ type: "smartZoom" } & Point)
	| ({ type: "pan"; dx: number; dy: number; ms: number } & Point)
	| { type: "keyDown" | "keyUp" | "keyRepeat"; key: string }
	| { type: "text"; text: string; delayMs: number }
	| { type: "capture" }
	| { type: "wait"; ms: number };

export type Checkpoint = Point & { width: number; height: number; timeoutMs: number; end: number; step: number };

export const TRACKPAD = ["pinch", "rotate", "pan", "swipe", "smartZoom"];

const MODS: Record<string, string> = {
	cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", win: "cmd", "⌘": "cmd", ctrl: "ctrl", control: "ctrl", "⌃": "ctrl",
	alt: "alt", option: "alt", opt: "alt", "⌥": "alt", shift: "shift", "⇧": "shift", fn: "fn",
	rightshift: "rightshift", rightctrl: "rightctrl", rightcontrol: "rightctrl", rightalt: "rightalt", rightoption: "rightalt", rightcmd: "rightcmd", rightcommand: "rightcmd",
};
const KEYS = ["return", "tab", "space", "delete", "forwarddelete", "escape", "left", "right", "up", "down", "home", "end", "pageup", "pagedown", "insert", "menu", "pause", "printscreen", "scrolllock", "numlock", "capslock"];
const KEY_ALIASES: Record<string, string> = {
	enter: "return", esc: "escape", backspace: "delete", del: "forwarddelete", arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down", pgup: "pageup", pgdn: "pagedown", pgdown: "pagedown", spacebar: "space", "↵": "return", "⎋": "escape", "⇥": "tab", "⌫": "delete",
	comma: ",", period: ".", dot: ".", plus: "+", minus: "-", slash: "/", backslash: "\\", semicolon: ";", quote: "'", backtick: "`", grave: "`", equal: "=", equals: "=", leftbracket: "[", rightbracket: "]",
	numpadplus: "numpadadd", numpadminus: "numpadsubtract", numpadperiod: "numpaddecimal", numpaddot: "numpaddecimal", numpadslash: "numpaddivide", numpadasterisk: "numpadmultiply", numpadreturn: "numpadenter",
};

function modifier(m: string, part: string) {
	const name = m.toLowerCase();
	if (!Object.hasOwn(MODS, name)) throw new Error(`"${m}" in "${part}" is not a modifier key. Use cmd, ctrl, alt, shift or fn.`);
	return MODS[name];
}

/** "cmd+shift+s return" as the keys to press, in order. Use 'comma' where a separator is ambiguous. */
export function parseKeys(text: unknown): Array<{ key: string; mods: string[] }> {
	const input = typeof text === "string" ? text.trim() : "";
	const parts = input.replace(/(^|[+\s]),(?=$|\s)/g, "$1comma").split(/[\s,]+/).filter(Boolean);
	if (!parts.length) throw new Error('Say which key: for example "return", "tab" or "cmd+s".');
	return parts.map((part) => {
		const pieces = part === "+" ? ["+"] : part.endsWith("++") ? [...part.slice(0, -2).split("+"), "+"] : part.split("+");
		const last = pieces.pop() ?? "";
		const mods = pieces.map((m) => modifier(m, part));
		const name = last.toLowerCase().replace(/[-_]/g, "").replace(/^(?:kp|keypad|num)(?=\d|add|subtract|multiply|divide|decimal|enter|period|plus|minus|dot|slash|asterisk|equal|clear)/, "numpad");
		const key = Object.hasOwn(MODS, name) ? MODS[name] : Object.hasOwn(KEY_ALIASES, name) ? KEY_ALIASES[name]
			: KEYS.includes(name) || /^(?:f(?:[1-9]|1\d|2[0-4])|numpad(?:\d|add|subtract|multiply|divide|decimal|enter|equal|clear))$/.test(name) ? name
			: [...last].length === 1 && !/\p{Cc}/u.test(last) ? last.toLowerCase() : undefined;
		if (!key) throw new Error(`"${last}" is not a key. Use one character, a function or numpad key, or one of: ${KEYS.join(", ")}. To type text, use app_type.`);
		return { key, mods: [...new Set(mods)] };
	});
}

/** The Windows key acts on the system, not the named app. Map command shortcuts to control. */
export function modsFor(system: System | "browser", mods: string[]): string[] {
	if (system === "mac" || system === "browser") return [...new Set(mods)];
	if (mods.includes("fn")) throw new Error(`There is no fn key to press on ${system === "windows" ? "Windows" : "Linux"}. Use ctrl, alt or shift, for example ctrl+s.`);
	return [...new Set(mods.map((m) => (m === "cmd" ? "ctrl" : m === "rightcmd" ? "rightctrl" : m)))];
}

export function integer(value: unknown, label: string, min: number, max: number, fallback?: number): number {
	if (value === undefined && fallback !== undefined) return fallback;
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
	return value;
}

export function buttonOf(value: unknown): Button {
	if (value === undefined) return "left";
	if (!BUTTONS.includes(value as Button)) throw new Error(`button must be one of: ${BUTTONS.join(", ")}.`);
	return value as Button;
}

function numberIn(v: unknown, name: string, min: number, max: number) {
	if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be between ${min} and ${max}.`);
	return v;
}

export function typing(text: unknown, delay: unknown) {
	if (typeof text !== "string" || !text || text.includes("\0") || !text.isWellFormed()) throw new Error("Give nonempty Unicode text without null characters.");
	const delayMs = integer(delay, "delayMs", 0, 1000, 0);
	const count = [...text].length;
	return { text, delayMs, count, duration: (count - 1) * delayMs + count * 12 };
}

type Args = Record<string, any>;
const fields: Record<string, string[]> = {
	move: ["x", "y", "durationMs", "pressure", "tiltX", "tiltY"], moveBy: ["dx", "dy", "durationMs", "pressure", "tiltX", "tiltY"],
	down: ["button", "count", "pressure", "tiltX", "tiltY"], up: ["button"], click: ["button", "count", "holdMs"],
	pinch: ["magnification", "durationMs"], rotate: ["degrees", "durationMs"], swipe: ["direction"], smartZoom: [], pan: ["dx", "dy", "durationMs"], text: ["text", "delayMs"],
	scroll: ["direction", "amount", "unit"], keyDown: ["key"], keyUp: ["key"], keyRepeat: ["key"], key: ["keys", "holdMs", "intervalMs", "repeatMs"], wait: ["ms"],
	capture: [], waitForChange: ["x", "y", "width", "height", "timeoutMs"], touch: ["contacts", "durationMs"],
};

// The regular tools and the advanced sequence use exactly the same timing, targeting and releases.
export function inputPlan(tool: string, args: Args, system: System | "browser", position: (x: unknown, y: unknown) => Point) {
	const browser = system === "browser";
	const allowed = browser ? { ...fields, swipe: ["direction", "distance", "durationMs"], zoom: ["scale"] } : fields;
	const events: InputEvent[] = [];
	const points: Point[] = [];
	const checks: Checkpoint[] = [];
	let captures = 0;
	const keys = new Set<string>();
	const buttons = new Map<Button, number>();
	let duration = 0;
	let pen: Pen | undefined;
	let cursor: Point | undefined;
	let fingers = new Map<number, Point>();
	function sample(s: Args): Pen | undefined {
		if (s.pressure === undefined && s.tiltX === undefined && s.tiltY === undefined) return pen;
		if (system === "linux") throw new Error("Pen pressure and tilt need macOS or Windows.");
		if (s.type === "down" ? buttonOf(s.button) !== "left" : !pen) throw new Error("Start a pen stroke with a left down step and pressure.");
		const value = (k: keyof Pen, min: number) => {
			const n = s[k] === undefined ? pen?.[k] ?? 0 : s[k];
			if (!Number.isFinite(n) || n < min || n > 1) throw new Error(`${k} must be between ${min} and 1.`);
			return n;
		};
		return { pressure: value("pressure", 0), tiltX: value("tiltX", -1), tiltY: value("tiltY", -1) };
	}
	function budget(ms: number) {
		duration += ms;
		if (duration > 12_000 || events.length >= 2048) throw new Error("This gesture is too long. Split it into calls of at most 12 seconds and 2,048 events each.");
	}
	function send(event: InputEvent) {
		let ms = "ms" in event ? event.ms ?? 0 : 0;
		if (browser && event.type === "smartZoom") ms = 140;
		if (event.type === "text") ms = typing(event.text, event.delayMs).duration;
		if (event.type === "scroll") ms = Math.ceil((Math.abs(event.dx) + Math.abs(event.dy)) / (event.unit === "pixel" ? 12 : 1)) * 20;
		budget(ms);
		events.push(event);
	}
	const wait = (ms: number) => { if (ms) send({ type: "wait", ms }); };
	function move(at: Point, ms: number, target?: Pen) {
		const from = cursor;
		cursor = at;
		points.push(at);
		if (ms && !from) throw new Error("Start with a move to the starting point, then give durationMs on the move to the destination.");
		const n = Math.max(1, Math.ceil(ms / 15));
		for (let i = 1; i <= n; i++) {
			wait(Math.round(ms * i / n) - Math.round(ms * (i - 1) / n));
			const lerp = (a: number, b: number) => i === n ? b : a + (b - a) * i / n;
			const point = from ? { x: lerp(from.x, at.x), y: lerp(from.y, at.y) } : at;
			const tip = pen && target && { pressure: lerp(pen.pressure, target.pressure), tiltX: lerp(pen.tiltX, target.tiltX), tiltY: lerp(pen.tiltY, target.tiltY) };
			send({ type: "move", ...point, ...(tip && { pen: tip }) });
		}
		pen = target;
	}
	function pointer() {
		if (!cursor) throw new Error(`Start with a move to x and y in the last ${browser ? "browser_take_screenshot" : "app_screenshot"}.`);
		return cursor;
	}
	// Each touch frame lists all fingers still on the screen. An omitted finger lifts
	// at its last point. A timed move keeps the same contacts for its entire duration.
	function touch(s: Args) {
		if (system !== "windows" && !browser) throw new Error("Touchscreen contacts need Windows.");
		if (buttons.size) throw new Error("Release the mouse or pen before touching the screen.");
		if (!Array.isArray(s.contacts) || s.contacts.length > 10 || !s.contacts.length && !fingers.size) throw new Error("Give up to ten contacts. Use [] to lift all fingers.");
		const next = new Map<number, Point>();
		for (const c of s.contacts) {
			if (!c || Object.keys(c).some((k) => !["id", "x", "y"].includes(k))) throw new Error("Each contact takes only id, x and y.");
			const id = integer(c.id, "id", 1, 10);
			if (next.has(id)) throw new Error("Use a different id for each finger.");
			const at = position(c.x, c.y);
			points.push(at);
			if (points.length > 256) throw new Error("Split the path into calls of at most 256 points.");
			next.set(id, at);
		}
		const ms = integer(s.durationMs, "durationMs", 1, 10_000, 0);
		if (ms && (next.size !== fingers.size || [...next.keys()].some((id) => !fingers.has(id)))) throw new Error("Set durationMs only when moving the same fingers.");
		const n = Math.max(1, Math.ceil(ms / 15));
		for (let i = 1; i <= n; i++) {
			wait(Math.round(ms * i / n) - Math.round(ms * (i - 1) / n));
			const contacts: Contact[] = [];
			for (const [id, at] of fingers) if (!next.has(id)) contacts.push({ id, phase: "up", ...at });
			for (const [id, to] of next) {
				const from = fingers.get(id);
				const at = !from || i === n ? to : { x: from.x + (to.x - from.x) * i / n, y: from.y + (to.y - from.y) * i / n };
				contacts.push({ id, phase: from ? "move" : "down", ...at });
			}
			send({ type: "touch", contacts });
		}
		fingers = next;
		cursor = undefined; // Windows may promote a primary contact to a mouse event.
	}
	function mouse(button: Button, down: boolean, count = 1) {
		if (buttons.has(button) === down) throw new Error(`The ${button} button is already ${down ? "down" : "up"}.`);
		if (down) buttons.set(button, count);
		else { count = buttons.get(button)!; buttons.delete(button); }
		const tip = button === "left" && pen ? { ...pen, pressure: down ? pen.pressure : 0 } : undefined;
		send({ type: down ? "down" : "up", ...pointer(), button, count, ...(tip && { pen: tip }) });
		if (!down && button === "left") pen = undefined;
	}
	function change(key: string, down: boolean) {
		if (keys.has(key) === down) throw new Error(`The ${key} key is already ${down ? "down" : "up"}.`);
		if (down) keys.add(key); else keys.delete(key);
		send({ type: down ? "keyDown" : "keyUp", key });
	}
	function repeat(key: string) {
		if (system === "linux") throw new Error("X11 controls key repeat. Use a hold or a sequence of separate presses.");
		if (!keys.has(key) || Object.hasOwn(MODS, key)) throw new Error("Repeat a held key, not a modifier.");
		send({ type: "keyRepeat", key });
	}
	function modified(mods: string[], act: () => void) {
		const extra = modsFor(system, mods).filter((m) => !keys.has(m));
		for (const m of extra) { change(m, true); wait(12); }
		act();
		for (const m of extra.reverse()) { wait(10); change(m, false); }
	}
	function keyOn(key: string) {
		return Object.hasOwn(MODS, key) ? modsFor(system, [key])[0] : key;
	}
	function step(s: Args, index = 0) {
		if (TRACKPAD.includes(s.type) && system !== "mac" && !browser) throw new Error("Native trackpad gestures need macOS.");
		if (browser && buttons.size && ["pinch", "rotate", "swipe", "smartZoom", "zoom"].includes(s.type)) throw new Error("Release the mouse or pen before a touch gesture or zoom.");
		if (fingers.size && !["touch", "wait", "capture", "key", "keyDown", "keyUp", "keyRepeat"].includes(s.type)) throw new Error("Lift all fingers with a touch step and contacts: [] first.");
		if (pen && ["click", "down", "scroll", ...TRACKPAD].includes(s.type)) throw new Error("Lift the pen before using the mouse or trackpad.");
		switch (s.type) {
			case "touch": return touch(s);
			case "move": case "moveBy": {
				const p = s.type === "move" ? position(s.x, s.y) : position(pointer().x + numberIn(s.dx, "dx", -4000, 4000), pointer().y + numberIn(s.dy, "dy", -4000, 4000));
				return move(p, integer(s.durationMs, "durationMs", 0, 10_000, 0), sample(s));
			}
			case "pinch": case "rotate": {
				const delta = s.type === "pinch" ? numberIn(s.magnification, "magnification", -0.99, 4) : numberIn(s.degrees, "degrees", -720, 720);
				if (!delta) throw new Error("A gesture needs a nonzero change.");
				return send({ type: s.type, ...pointer(), delta, ms: integer(s.durationMs, "durationMs", 1, 10_000, 240) });
			}
			case "swipe":
				if (!["up", "down", "left", "right"].includes(s.direction)) throw new Error("Give a swipe direction: up, down, left or right.");
				return send({ type: "swipe", ...pointer(), direction: s.direction, ...(browser && { distance: integer(s.distance, "distance", 1, 4000, 120), ms: integer(s.durationMs, "durationMs", 1, 10_000, 240) }) });
			case "zoom": return send({ type: "zoom", scale: numberIn(s.scale, "scale", 1, 5) });
			case "smartZoom": return send({ type: "smartZoom", ...pointer() });
			case "pan": {
				const dx = integer(s.dx, "dx", -4000, 4000), dy = integer(s.dy, "dy", -4000, 4000);
				if (!dx && !dy) throw new Error("Give a nonzero pan distance.");
				return send({ type: "pan", ...pointer(), dx, dy, ms: integer(s.durationMs, "durationMs", 1, 10_000, 240) });
			}
			case "text": {
				if (buttons.size || keys.size) throw new Error("Release all keys and buttons before typing text.");
				const { text, delayMs } = typing(s.text, s.delayMs);
				return send({ type: "text", text, delayMs });
			}
			case "up": return mouse(buttonOf(s.button), false);
			case "down": case "click": {
				const button = buttonOf(s.button);
				const count = integer(s.count, "count", 1, 3, 1);
				const tip = sample(s);
				if (tip && (buttons.size || count !== 1)) throw new Error("Start a pen stroke with a single press and no other buttons down.");
				for (let i = 1; i <= count; i++) {
					// Hold the final press for double-click-and-drag word selection.
					if (s.type === "down" && i === count) { pen = tip; return mouse(button, true, i); }
					mouse(button, true, i);
					wait(integer(s.holdMs, "holdMs", 0, 10_000, 20));
					mouse(button, false, i);
					if (i < count) wait(40);
				}
				break;
			}
			case "scroll": {
				const unit = s.unit === undefined ? "line" : s.unit;
				if (unit !== "line" && unit !== "tick" && !((system === "mac" || browser) && unit === "pixel")) throw new Error("unit is line or tick, or pixel on macOS.");
				const amount = integer(s.amount, "amount", 1, unit === "pixel" ? 1000 : 100, unit === "tick" ? 1 : 5);
				const d = s.direction;
				if (!["up", "down", "left", "right"].includes(d)) throw new Error("direction is up, down, left or right.");
				send({ type: "scroll", ...pointer(), dx: d === "left" ? amount : d === "right" ? -amount : 0, dy: d === "up" ? amount : d === "down" ? -amount : 0, unit });
				break;
			}
			case "keyDown": case "keyUp": case "keyRepeat": {
				const parsed = parseKeys(s.key);
				if (parsed.length !== 1 || parsed[0].mods.length) throw new Error("Give one key at a time. Use a key step for shortcuts.");
				const key = keyOn(parsed[0].key);
				return s.type === "keyRepeat" ? repeat(key) : change(key, s.type === "keyDown");
			}
			case "key": {
				const parsed = parseKeys(s.keys);
				const interval = integer(s.intervalMs, "intervalMs", 0, 5000, 32);
				const hold = integer(s.holdMs, "holdMs", 0, 10_000, 16);
				const rate = integer(s.repeatMs, "repeatMs", 10, 5000, 0);
				if (rate && rate >= hold) throw new Error("Set holdMs longer than repeatMs to repeat a key.");
				for (const [i, k] of parsed.entries()) {
					if (i) wait(interval);
					modified(k.mods, () => {
						const key = keyOn(k.key);
						change(key, true);
						let left = hold;
						while (rate && left > rate) { wait(rate); repeat(key); left -= rate; }
						wait(left);
						change(key, false);
					});
				}
				break;
			}
			case "capture":
				if (++captures > 3) throw new Error("Use at most three captures per sequence.");
				return send({ type: "capture" });
			case "waitForChange": {
				// A check splits playback into native calls. No input may stay down between them.
				if (keys.size || buttons.size) throw new Error("Release held keys and buttons before waitForChange. Use capture to see a held gesture.");
				if (events.length === (checks.at(-1)?.end ?? 0)) throw new Error("Put waitForChange after the action that should change the picture.");
				const x = integer(s.x, "x", 0, 3999), y = integer(s.y, "y", 0, 3999);
				const width = integer(s.width, "width", 1, 4000), height = integer(s.height, "height", 1, 4000);
				position(x + width - 1, y + height - 1);
				const timeoutMs = integer(s.timeoutMs, "timeoutMs", 500, 5000, 2000);
				budget(timeoutMs);
				checks.push({ x, y, width, height, timeoutMs, end: events.length, step: index + 1 });
				return;
			}
			case "wait": return wait(integer(s.ms, "ms", 1, 10_000));
			default: throw new Error("Unknown input step.");
		}
	}
	if (tool === "app_input" || tool === "browser_input") {
		if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 256) throw new Error("Give 1 to 256 steps in one call.");
		for (const [i, s] of args.steps.entries()) {
			try {
				if (!s || typeof s.type !== "string" || !Object.hasOwn(allowed, s.type)) throw new Error(`Use type ${Object.keys(allowed).join(", ")}.`);
				for (const k of Object.keys(s)) if (k !== "type" && !allowed[s.type].includes(k)) throw new Error(`${s.type} does not take ${k}.`);
				step(s, i);
			} catch (e) { throw new Error(`Step ${i + 1}: ${(e as Error).message}`); }
		}
		if (fingers.size) throw new Error("End the touch gesture with contacts: []. Nothing was sent.");
		if (keys.size || buttons.size) throw new Error("End the sequence with keyUp or up for each held key or button. Nothing was sent.");
	} else if (tool === "app_key") step({ ...args, type: "key" });
	else {
		const mods = args.modifiers === undefined ? [] : args.modifiers;
		if (!Array.isArray(mods) || mods.some((m) => typeof m !== "string")) throw new Error('Give modifiers as a list, for example ["shift"].');
		modified(mods.map((m) => modifier(m, "modifiers")), () => {
			move(position(args.x, args.y), 0);
			wait(30);
			if (tool === "app_drag") {
				const button = buttonOf(args.button);
				mouse(button, true);
				wait(integer(args.holdMs, "holdMs", 0, 10_000, 80));
				move(position(args.to_x, args.to_y), integer(args.durationMs, "durationMs", 1, 10_000, 180));
				wait(40);
				mouse(button, false);
			} else if (tool !== "app_move") step({ ...args, type: tool.slice(4) });
		});
	}
	return { events, points, duration, checks, captures };
}
