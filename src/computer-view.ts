// Live window preview for a conversation's app control (mcp/computer.ts), for a UI of the owner's
// own (the Pine app, web, or mobile). Mirrors src/browser-view.ts: mcp/computer.ts listens on a
// loopback door with a random 64-hex bearer token written to <dataDir>/computer-views/<perm>.json
// (mode 0600, outside agent sandboxes). Only the daemon talks to that door, on behalf of the
// authenticated control API. No agent has a tool for it.
import fs from "node:fs";
import path from "node:path";

export type ComputerMode = "background" | "foreground";

export interface ComputerPointer {
	/** Normalized 0..1 coordinates inside the tracked window frame. */
	x: number;
	y: number;
	kind: "click" | "press" | "type" | "move" | "drag";
}

export interface ComputerActivity {
	at: number;
	tool: string;
	label: string;
	mode: ComputerMode;
	pointer?: ComputerPointer;
}

export interface ComputerState {
	/** True while a computer tool is running or within the brief post-call grace window. */
	active: boolean;
	app?: string;
	window?: string;
	mode?: ComputerMode;
	/** True once at least one JPEG frame is available from /computer/frame. */
	hasFrame: boolean;
	/** Monotonic frame revision so clients skip redundant decodes when idle. */
	seq: number;
	width?: number;
	height?: number;
	activity?: ComputerActivity;
}

const IDLE: ComputerState = { active: false, hasFrame: false, seq: 0 };

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max) : "");
const unit = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined);
const KIND = new Set<ComputerPointer["kind"]>(["click", "press", "type", "move", "drag"]);

function pointerOf(raw: any): ComputerPointer | undefined {
	const x = unit(raw?.x), y = unit(raw?.y);
	if (x === undefined || y === undefined || !KIND.has(raw?.kind)) return undefined;
	return { x, y, kind: raw.kind };
}

function activityOf(raw: any): ComputerActivity | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const at = typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : undefined;
	const tool = line(raw.tool, 64);
	const label = line(raw.label, 160);
	const mode: ComputerMode = raw.mode === "foreground" ? "foreground" : "background";
	if (at === undefined || !tool || !label) return undefined;
	const pointer = pointerOf(raw.pointer);
	return { at, tool, label, mode, ...(pointer ? { pointer } : {}) };
}

function stateOf(raw: any): ComputerState {
	if (!raw || typeof raw !== "object") return IDLE;
	const app = line(raw.app, 120) || undefined;
	const win = line(raw.window, 200) || undefined;
	const mode: ComputerMode | undefined = raw.mode === "foreground" || raw.mode === "background" ? raw.mode : undefined;
	const seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
	const width = Number.isInteger(raw.width) && raw.width > 0 && raw.width <= 8000 ? raw.width : undefined;
	const height = Number.isInteger(raw.height) && raw.height > 0 && raw.height <= 8000 ? raw.height : undefined;
	const activity = activityOf(raw.activity);
	return {
		active: raw.active === true,
		...(app ? { app } : {}),
		...(win ? { window: win } : {}),
		...(mode ? { mode } : {}),
		hasFrame: raw.hasFrame === true,
		seq,
		...(width && height ? { width, height } : {}),
		...(activity ? { activity } : {}),
	};
}

export class ComputerViews {
	private readonly dir: string;

	constructor(dir: string) {
		this.dir = dir;
	}

	/** Where the computer server of a conversation writes its loopback door details. */
	file(perm: string): string {
		return path.join(this.dir, `${encodeURIComponent(perm)}.json`);
	}

	/** Nothing is left over from a previous daemon run. */
	clear(): void {
		fs.rmSync(this.dir, { recursive: true, force: true });
	}

	private door(perm: string): { base: string; token: string } | undefined {
		try {
			const said = JSON.parse(fs.readFileSync(this.file(perm), "utf8"));
			if (!Number.isInteger(said.port) || said.port < 1 || said.port > 65535 || typeof said.token !== "string" || !/^[0-9a-f]{64}$/.test(said.token)) return undefined;
			return { base: `http://127.0.0.1:${said.port}`, token: said.token };
		} catch {
			return undefined;
		}
	}

	private async ask(perm: string, method: "GET" | "POST", at: string, ms = 10_000): Promise<Response | undefined> {
		const door = this.door(perm);
		if (!door) return undefined;
		try {
			const res = await fetch(door.base + at, {
				method,
				headers: { authorization: `Bearer ${door.token}` },
				redirect: "error",
				signal: AbortSignal.timeout(ms),
			});
			if (res.ok) return res;
			await res.body?.cancel();
		} catch {
			return undefined;
		}
	}

	has(perm: string): boolean {
		return this.door(perm) !== undefined;
	}

	async state(perm: string): Promise<ComputerState> {
		const res = await this.ask(perm, "GET", "/state", 5000);
		if (!res) return IDLE;
		return stateOf(await res.json().catch(() => undefined));
	}

	/** The latest JPEG window frame, or undefined if none is available yet. */
	async frame(perm: string): Promise<Buffer | undefined> {
		const res = await this.ask(perm, "GET", "/frame", 10_000);
		if (!res?.body) return undefined;
		if (res.status !== 200 || res.headers.get("content-type") !== "image/jpeg") {
			await res.body.cancel().catch(() => {});
			return undefined;
		}
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			for await (const chunk of res.body) {
				size += chunk.length;
				if (size >= 20_000_000) return undefined;
				chunks.push(chunk);
			}
		} catch {
			return undefined;
		}
		const bytes = Buffer.concat(chunks, size);
		return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : undefined;
	}

	/** Owner-only: bring the currently previewed app window to the front on the host computer. */
	async focus(perm: string): Promise<boolean> {
		const res = await this.ask(perm, "POST", "/focus", 10_000);
		if (!res) return false;
		const data = (await res.json().catch(() => undefined)) as { ok?: boolean } | undefined;
		return data?.ok === true;
	}
}
