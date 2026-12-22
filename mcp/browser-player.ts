// Playwright --init-page hook. This runs on the Node Page object, never in the web page.
// The only argument from the fixed MCP call is Pine's serial number. Input and cancellation
// travel on the private child-process channel, not in JavaScript or a page-visible binding.
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { CDPSession, ElementHandle, FileChooser, Frame, Page } from "playwright-core";
import type { LoginGrant } from "../src/browser-login.ts";
import { uploadRefusal } from "../src/browser-upload.ts";
import { type BrowserPlan, touchPath, validateViewport } from "./browser-input.ts";
import type { Checkpoint, InputEvent, Point } from "./computer-input.ts";

type Request = { id: number; plan?: BrowserPlan; hosted?: boolean };
type Upload = { upload: number; plan?: { target: string; origin: string; files: Array<{ name: string; file: string }> } };
type Login = { login: number; plan?: { username?: string; password?: string; submit?: string; grant: LoginGrant } };
type Button = "left" | "middle" | "right";
type Finger = Point & { id: number };

export default function init({ page }: { page: Page }) {
	Object.defineProperty(page, "pineInput", { configurable: true, value: async (id: number) => {
		const stop = new AbortController();
		const { promise, resolve } = Promise.withResolvers<Request>();
		const receive = (msg: Request) => {
			if (msg?.id !== id) return;
			if (!msg.plan) stop.abort();
			resolve(msg);
		};
		const timer = setTimeout(() => receive({ id }), 5000);
		process.on("message", receive);
		try {
			process.send!({ input: id });
			const { plan, hosted } = await promise;
			clearTimeout(timer);
			if (!plan) throw new Error("Browser input cancelled.");
			return await play(page, plan, !!hosted, stop);
		} finally {
			clearTimeout(timer);
			process.off("message", receive);
		}
	} });
	Object.defineProperty(page, "pineUpload", { configurable: true, value: async (id: number) => {
		const { promise, resolve } = Promise.withResolvers<Upload>();
		const receive = (msg: Upload) => msg?.upload === id && resolve(msg);
		const timer = setTimeout(() => receive({ upload: id }), 5000);
		process.on("message", receive);
		try {
			process.send!({ upload: id });
			const { plan } = await promise;
			if (!plan) throw new Error("The upload was cancelled.");
			await upload(page, plan);
			return "done";
		} finally {
			clearTimeout(timer);
			process.off("message", receive);
		}
	} });
	Object.defineProperty(page, "pineLogin", { configurable: true, value: async (id: number) => {
		const { promise, resolve } = Promise.withResolvers<Login>();
		const receive = (msg: Login) => msg?.login === id && resolve(msg);
		const timer = setTimeout(() => receive({ login: id }), 5000);
		process.on("message", receive);
		try {
			process.send!({ login: id });
			const { plan } = await promise;
			if (!plan) throw new Error("The login was cancelled.");
			return await login(page, plan);
		} finally {
			clearTimeout(timer);
			process.off("message", receive);
		}
	} });
}

/** Whether a field takes what is meant for it: a password goes into nothing that shows it. */
const takes = (e: Element, kind: "username" | "password") => {
	const type = e instanceof HTMLInputElement ? e.type : "";
	return (kind === "password" ? type === "password" : ["text", "email", "tel"].includes(type)) && !(e as HTMLInputElement).disabled && !(e as HTMLInputElement).readOnly;
};

/**
 * Writes a value the way a script does, without giving the field the focus. In the owner's own browser another extension (a
 * password manager) may answer the focus with a menu in the page, and Chrome then takes the tab away from pine's.
 */
const put = (e: Element, value: string): boolean => {
	if ((e as HTMLInputElement).value === value) return true;
	// Past a framework's own setter, and told to it, so that its copy follows.
	Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, value);
	for (const type of ["input", "change"]) e.dispatchEvent(new Event(type, { bubbles: true }));
	return (e as HTMLInputElement).value === value;
};

/** Said to the agent as it is. Anything else may be Playwright's, which writes what it was filling in into its errors. */
class Refused extends Error {}

/**
 * Fills the owner's login in, sends the form and empties the password field if the page kept it. Site and field are
 * looked at again right before each value: the page may have changed since the owner was asked.
 */
async function login(page: Page, plan: NonNullable<Login["plan"]>): Promise<string> {
	const { origin, ...values } = plan.grant;
	const fields: Array<{ kind: "username" | "password"; field: ElementHandle<Element> }> = [];
	for (const kind of ["username", "password"] as const) {
		if (plan[kind]) fields.push({ kind, field: (await page.locator(`aria-ref=${plan[kind]}`).elementHandle({ timeout: 5000 })) as ElementHandle<Element> });
	}
	const check = async ({ kind, field }: (typeof fields)[number]) => {
		const frames: string[] = [];
		for (let f = await field.ownerFrame(); f; f = f.parentFrame()) frames.push(f.url());
		const why = frames.length ? uploadRefusal(origin, page.url(), frames, `${kind} field`) : `the ${kind} field is gone`;
		if (why) throw new Refused(why);
		if (!(await field.evaluate(takes, kind))) throw new Refused(kind === "password" ? "that is not a password field" : "that is not a field for a username");
		if (!(await field.isVisible())) throw new Refused(`the ${kind} field cannot be seen`);
	};
	const secret = fields.find((f) => f.kind === "password")?.field;
	let sent = false;
	try {
		for (const f of fields) await check(f);
		for (const f of fields) {
			await check(f);
			if (!(await f.field.evaluate(put, values[f.kind]))) throw new Refused(`the ${f.kind} field did not keep what was filled in`);
		}
		// Where the form goes is looked at with the values in it, right before it is sent.
		const goes = await fields.at(-1)!.field.evaluate((e) => {
			const form = (e as HTMLInputElement).form;
			return form ? new URL(form.getAttribute("action") || "", form.ownerDocument.baseURI).protocol : "";
		});
		if (secret && goes === "http:" && origin.startsWith("https:")) throw new Refused("the form would send the password without encryption");
		sent = true;
		if (plan.submit) await page.locator(`aria-ref=${plan.submit}`).click({ timeout: 5000 });
		else {
			const last = fields.at(-1)!.field;
			const asked = await last.evaluate((e) => {
				const form = (e as HTMLInputElement).form;
				form?.requestSubmit();
				return Boolean(form);
			});
			if (!asked) await last.press("Enter", { timeout: 5000 });
		}
		// A page that signs in without going elsewhere needs the field until it has read it.
		for (let i = 0; secret && i < 20; i++) {
			await delay(250);
			if (!(await secret.evaluate((e) => e.isConnected && (e as HTMLInputElement).value !== "").catch(() => false))) return "sent";
		}
		return secret ? "kept" : "sent";
	} catch (e) {
		const lost = e instanceof Error && /has been closed|Target closed|Session closed|No session/i.test(e.message);
		const why = e instanceof Refused ? e.message : lost ? "pine lost the tab. In your owner's own browser another extension, such as a password manager, can cause that by opening its menu in the page" : "the page did not take it";
		throw new Error(sent ? `The form was filled in, but not sent for sure: ${why}.` : `Nothing was sent: ${why}. Look at the page again before you retry.`);
	} finally {
		await secret?.evaluate(put, "").catch(() => {});
	}
}

/** Gives a page the files the owner said yes to, through a file field or the button that asks for one. */
async function upload(page: Page, plan: NonNullable<Upload["plan"]>) {
	const at = page.locator(`aria-ref=${plan.target}`);
	let field = (await at.elementHandle({ timeout: 5000 })) as ElementHandle<Element>;
	let chooser: FileChooser | undefined;
	if (!(await field.evaluate((e) => e.tagName === "INPUT" && (e as HTMLInputElement).type === "file"))) {
		const { promise: asked, resolve } = Promise.withResolvers<FileChooser>();
		// Playwright's own server would take the chooser for one that waits for an answer, and give up on this call.
		const others = (page as any).listeners("filechooser") as Array<(c: FileChooser) => void>;
		page.on("filechooser", resolve);
		for (const l of others) page.off("filechooser", l);
		try {
			await at.click({ timeout: 5000 });
			chooser = await Promise.race([asked, delay(8000, undefined, { ref: false })]);
		} finally {
			for (const l of others) page.on("filechooser", l);
			page.off("filechooser", resolve);
		}
		if (!chooser) throw new Error("A click on that did not ask for a file. Give the page's upload button or file field.");
		field = chooser.element() as ElementHandle<Element>;
	}
	const files = await Promise.all(plan.files.map(async (f) => ({ name: f.name, mimeType: "", buffer: await fs.readFile(f.file) })));
	const frames: string[] = [];
	for (let f = await field.ownerFrame(); f; f = f.parentFrame()) frames.push(f.url());
	const why = frames.length ? uploadRefusal(plan.origin, page.url(), frames) : "the file field is gone";
	if (why) throw new Error(`Nothing was uploaded: ${why}. Look at the page again before you retry.`);
	await field.setInputFiles(files, { timeout: 30_000 });
}

// A hosted tab already has a debugger. The two hosts deliberately refuse browser-wide
// Target.attachToBrowserTarget (which newCDPSession requests). Borrow only this page's
// existing main-frame session. Never detach it, or fall back to a different target.
function hostedSession(page: Page): Pick<CDPSession, "send"> {
	const session = (page as any)._connection?.toImpl?.(page)?.delegate?._mainFrameSession?._client;
	if (!session?.send) throw new Error("Playwright can't reach this tab's input session. Use the individual browser tools.");
	return session;
}

async function play(page: Page, plan: BrowserPlan, hosted: boolean, stop: AbortController) {
	const { signal } = stop;
	const interrupt = () => stop.abort();
	const navigated = (frame: Frame) => { if (frame === page.mainFrame()) interrupt(); };
	page.on("framenavigated", navigated).on("close", interrupt).on("crash", interrupt).on("dialog", interrupt);
	const timer = setTimeout(interrupt, 20_000);
	const keys = new Set<string>();
	const buttons = new Set<Button>();
	const captures: string[] = [];
	let touching = false;
	let pen: Point | undefined;
	let owned: CDPSession | undefined;
	let cdp: Pick<CDPSession, "send">;
	let scale = 1;
	let mouse: Point | undefined;
	const modifiers = () => {
		let bits = 0;
		for (const key of keys) bits |= ({ Alt: 1, Control: 2, Meta: 4, Shift: 8 })[key.replace(/Right$/, "")] ?? 0;
		return bits;
	};
	const at = (p: Point) => ({ x: p.x / scale, y: p.y / scale });
	const wait = (ms: number) => delay(ms, undefined, { signal });
	const sample = async (ms: number, send: (t: number, last: number) => Promise<void>) => {
		const start = performance.now();
		const n = Math.ceil(ms / 16);
		let last = 0;
		for (let i = 1; i <= n; i++) {
			await wait(Math.max(0, start + ms * i / n - performance.now()));
			await send(i / n, last);
			last = i / n;
		}
	};
	const touch = async (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", points: Finger[] = []) => {
		if (type === "touchStart") touching = true;
		await cdp.send("Input.dispatchTouchEvent", { type, modifiers: modifiers(), touchPoints: points.map((p) => ({ id: p.id, ...at(p) })) });
		if (type === "touchCancel" || (type === "touchEnd" && !points.length)) touching = false;
	};
	const viewport = async () => {
		if (!cdp) {
			const size = page.viewportSize();
			if (size) return size;
			return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
		}
		const { cssVisualViewport: v } = await cdp.send("Page.getLayoutMetrics");
		scale = v.scale;
		return { width: Math.round(v.clientWidth * scale), height: Math.round(v.clientHeight * scale) };
	};
	let width: number, height: number;
	const send = async (e: InputEvent) => {
		signal.throwIfAborted();
		// A raw pen stroke doesn't move Playwright's mouse. A zoom changes the CSS
		// position under the same point in the screenshot. Sync before the next press.
		if ("x" in e && (e.type === "move" || e.type === "down" || e.type === "pan" || e.type === "scroll") && !("pen" in e && e.pen)) {
			const p = at(e);
			if (e.type === "move" || p.x !== mouse?.x || p.y !== mouse?.y) {
				await page.mouse.move(p.x, p.y);
				mouse = p;
				signal.throwIfAborted();
			}
		}
		if ("pen" in e && e.pen) {
			const { pressure, tiltX, tiltY } = e.pen;
			pen = at(e);
			await cdp.send("Input.dispatchMouseEvent", { ...pen, pointerType: "pen", modifiers: modifiers(), force: pressure, tiltX: Math.round(90 * tiltX), tiltY: Math.round(90 * tiltY),
				type: e.type === "down" ? "mousePressed" : e.type === "up" ? "mouseReleased" : "mouseMoved", button: "left", buttons: e.type === "up" ? 0 : 1, clickCount: e.type === "move" ? 0 : 1 });
			if (e.type === "up") pen = undefined;
			return;
		}
		switch (e.type) {
			case "keyDown": case "keyRepeat": keys.add(e.key); return page.keyboard.down(e.key);
			case "keyUp": await page.keyboard.up(e.key); keys.delete(e.key); return;
			case "text": {
				if (!e.delayMs) return page.keyboard.insertText(e.text);
				let first = true;
				for (const c of e.text) {
					if (!first) await wait(e.delayMs);
					await page.keyboard.insertText(c);
					first = false;
				}
				return;
			}
			case "move": return;
			case "down": case "up": {
				const button = e.button as Button;
				if (e.type === "down") buttons.add(button);
				await page.mouse[e.type]({ button, clickCount: e.count });
				if (e.type === "up") buttons.delete(button);
				return;
			}
			case "scroll": {
				const unit = e.unit === "pixel" ? 1 : e.unit === "tick" ? 100 : 16;
				return page.mouse.wheel(-e.dx * unit, -e.dy * unit);
			}
			case "pan": return sample(e.ms, (t, last) => page.mouse.wheel(e.dx * (t - last), e.dy * (t - last)));
			case "touch": {
				const lifted = e.contacts.filter((p) => p.phase === "up");
				const active = e.contacts.filter((p) => p.phase !== "up");
				if (lifted.length) await touch("touchEnd", active.length ? lifted : []);
				if (active.length) await touch(active.some((p) => p.phase === "down") ? "touchStart" : "touchMove", active);
				else await viewport();
				return;
			}
			case "smartZoom": {
				for (let i = 0; i < 2; i++) {
					if (i) await wait(80);
					await touch("touchStart", [{ id: 1, x: e.x, y: e.y }]);
					await wait(30);
					await touch("touchEnd");
				}
				break;
			}
			case "pinch": case "rotate": case "swipe": {
				const path = touchPath(e, width, height);
				await touch("touchStart", path(0));
				await sample(e.ms!, (t) => touch("touchMove", path(t)));
				await touch("touchEnd");
				break;
			}
			case "zoom": await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: e.scale }); break;
			case "wait": return wait(e.ms);
			case "capture": {
				const image = await page.screenshot({ scale: "css", type: "jpeg", quality: 80, timeout: 3000 });
				if (image.length > 4_000_000) throw new Error("The screenshot is too large. Use browser_take_screenshot instead.");
				captures.push(image.toString("base64"));
				return;
			}
		}
		await viewport();
		if (e.type === "zoom" && Math.abs(e.scale - scale) > 0.01) throw new Error(`Requested ${e.scale}× zoom but the page is at ${scale.toFixed(2)}×. Later steps skipped.`);
	};
	const region = ({ x, y, width, height }: Checkpoint) => page.screenshot({ clip: { x, y, width, height }, scale: "css", type: "png", timeout: 2000 });
	try {
		if (hosted) cdp = hostedSession(page);
		else if (page.context().browser()?.browserType().name() === "chromium") cdp = owned = await page.context().newCDPSession(page);
		else if (plan.events.some((e) => ("pen" in e && e.pen) || ["touch", "pinch", "rotate", "swipe", "smartZoom", "zoom"].includes(e.type))) {
			throw new Error("Pen, touch and visual zoom need a Chromium tab. No input was sent.");
		}
		({ width, height } = await viewport());
		validateViewport(plan, width, height);
		let index = 0;
		for (const check of plan.checks) {
			const before = await region(check);
			while (index < check.end) await send(plan.events[index++]);
			const until = Date.now() + check.timeoutMs;
			let previous: Buffer | undefined;
			for (;;) {
				await wait(60);
				const now = await region(check);
				if (previous?.equals(now) && !before.equals(now)) break;
				if (Date.now() >= until) throw new Error(`Step ${check.step}: the region didn't settle on a different picture. Later steps skipped.`);
				previous = now;
			}
		}
		while (index < plan.events.length) await send(plan.events[index++]);
		signal.throwIfAborted();
		return { captures, scale };
	} catch (error) {
		if (signal.aborted) throw new Error("Browser input stopped. The page changed, the call timed out or it was cancelled. Check the page before retrying.");
		throw error;
	} finally {
		clearTimeout(timer);
		page.off("framenavigated", navigated).off("close", interrupt).off("crash", interrupt).off("dialog", interrupt);
		if (touching) await touch("touchCancel").catch(() => {});
		if (pen) await cdp!.send("Input.dispatchMouseEvent", { ...pen, pointerType: "pen", type: "mouseReleased", button: "left", buttons: 0 }).catch(() => {});
		for (const button of buttons) await page.mouse.up({ button }).catch(() => {});
		for (const key of [...keys].reverse()) await page.keyboard.up(key).catch(() => {});
		await owned?.detach().catch(() => {});
	}
}
