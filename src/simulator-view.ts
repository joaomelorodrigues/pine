// Live simulator/emulator view for a conversation (mcp/simulator.ts), shown inside the Code pane
// of the owner's Pine UI. Mirrors src/browser-view.ts and src/computer-view.ts: mcp/simulator.ts
// listens on a loopback door with a random 64-hex bearer token written to
// <dataDir>/simulator-views/<perm>.json (mode 0600, outside agent sandboxes). Only the daemon
// talks to that door on behalf of the authenticated control API. No agent has a tool for it.
import fs from "node:fs";
import path from "node:path";

export type SimulatorPlatform = "ios" | "android";
export type SimulatorKind = "simulator" | "emulator" | "device";
export type SimulatorOrientation = "portrait" | "landscape-left" | "landscape-right" | "portrait-upside-down";

export interface SimulatorDevice {
	id: string;
	name: string;
	platform: SimulatorPlatform;
	kind: SimulatorKind;
	state: "booted" | "shutdown" | "booting";
	runtime?: string;
	model?: string;
	wifi?: boolean;
}

export interface SimulatorState {
	/** True when a device is attached/active in this conversation. */
	open: boolean;
	platform?: SimulatorPlatform;
	device?: SimulatorDevice;
	devices: SimulatorDevice[];
	width?: number;
	height?: number;
	orientation?: SimulatorOrientation;
	hasFrame: boolean;
	/** Monotonic frame revision so clients skip redundant work when unchanged. */
	seq: number;
	busy?: string;
	error?: string;
	missing?: { ios?: string; android?: string };
	/** False when the agent has no enabled built-in simulator server configured. */
	available?: boolean;
	/** Why the simulator is unavailable ("not-configured" in pine.json or "sandbox-mode" in safe/manual mode). */
	unavailableReason?: "not-configured" | "sandbox-mode";
}

const CLOSED: SimulatorState = { open: false, devices: [], hasFrame: false, seq: 0 };

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max) : "");
const PLATFORMS = new Set<SimulatorPlatform>(["ios", "android"]);
const KINDS = new Set<SimulatorKind>(["simulator", "emulator", "device"]);
const STATES = new Set<SimulatorDevice["state"]>(["booted", "shutdown", "booting"]);
const ORIENTATIONS = new Set<SimulatorOrientation>(["portrait", "landscape-left", "landscape-right", "portrait-upside-down"]);

function deviceOf(raw: any): SimulatorDevice | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const id = line(raw.id, 160);
	const name = line(raw.name, 160);
	if (!id || !name || !PLATFORMS.has(raw.platform) || !KINDS.has(raw.kind) || !STATES.has(raw.state)) return undefined;
	const runtime = line(raw.runtime, 120) || undefined;
	const model = line(raw.model, 120) || undefined;
	return {
		id,
		name,
		platform: raw.platform,
		kind: raw.kind,
		state: raw.state,
		...(runtime ? { runtime } : {}),
		...(model ? { model } : {}),
		...(raw.wifi === true ? { wifi: true } : {}),
	};
}

function stateOf(raw: any): SimulatorState {
	if (!raw || typeof raw !== "object") return CLOSED;
	const devices = Array.isArray(raw.devices) ? raw.devices.slice(0, 100).map(deviceOf).filter((d: SimulatorDevice | undefined): d is SimulatorDevice => Boolean(d)) : [];
	const device = deviceOf(raw.device);
	const platform = PLATFORMS.has(raw.platform) ? (raw.platform as SimulatorPlatform) : device?.platform;
	const width = Number.isInteger(raw.width) && raw.width > 0 && raw.width <= 8000 ? raw.width : undefined;
	const height = Number.isInteger(raw.height) && raw.height > 0 && raw.height <= 8000 ? raw.height : undefined;
	const orientation = ORIENTATIONS.has(raw.orientation) ? (raw.orientation as SimulatorOrientation) : undefined;
	const seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
	const busy = line(raw.busy, 120) || undefined;
	const error = line(raw.error, 400) || undefined;
	const missingIos = line(raw.missing?.ios, 300) || undefined;
	const missingAndroid = line(raw.missing?.android, 300) || undefined;
	const missing = missingIos || missingAndroid ? { ...(missingIos ? { ios: missingIos } : {}), ...(missingAndroid ? { android: missingAndroid } : {}) } : undefined;
	return {
		open: raw.open === true,
		...(platform ? { platform } : {}),
		...(device ? { device } : {}),
		devices,
		...(width && height ? { width, height } : {}),
		...(orientation ? { orientation } : {}),
		hasFrame: raw.hasFrame === true,
		seq,
		...(busy ? { busy } : {}),
		...(error ? { error } : {}),
		...(missing ? { missing } : {}),
	};
}

export class SimulatorViews {
	private readonly dir: string;

	constructor(dir: string) {
		this.dir = dir;
	}

	/** Where a conversation's simulator server writes its loopback door details. */
	file(perm: string): string {
		return path.join(this.dir, `${encodeURIComponent(perm)}.json`);
	}

	/** Remove stale door files left over from a previous daemon run. */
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

	private async ask(perm: string, method: "GET" | "POST", at: string, body?: unknown, ms = 30_000): Promise<Response | undefined> {
		const door = this.door(perm);
		if (!door) return undefined;
		try {
			const res = await fetch(door.base + at, {
				method,
				headers: { authorization: `Bearer ${door.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
				body: body !== undefined ? JSON.stringify(body) : undefined,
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

	async state(perm: string): Promise<SimulatorState> {
		const res = await this.ask(perm, "GET", "/state", undefined, 10_000);
		if (!res) return CLOSED;
		return stateOf(await res.json().catch(() => undefined));
	}

	/** On-demand device discovery (only runs when the owner refreshes or opens the Simulator tab). */
	async devices(perm: string): Promise<SimulatorState> {
		const res = await this.ask(perm, "GET", "/devices", undefined, 20_000);
		if (!res) return CLOSED;
		return stateOf(await res.json().catch(() => undefined));
	}

	/** Latest JPEG or PNG frame of the active simulator/device, or undefined when none is ready. */
	async frame(perm: string): Promise<{ bytes: Buffer; mime: "image/jpeg" | "image/png" } | undefined> {
		const res = await this.ask(perm, "GET", "/frame", undefined, 15_000);
		if (!res?.body) return undefined;
		const ct = res.headers.get("content-type");
		if (res.status !== 200 || (ct !== "image/jpeg" && ct !== "image/png")) {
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
		const validJpeg = ct === "image/jpeg" && bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
		const validPng = ct === "image/png" && bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
		return validJpeg || validPng ? { bytes, mime: ct } : undefined;
	}

	/** Owner-driven interactive action (tap, swipe, key, text, button, boot, select, shutdown, open_url). */
	async input(perm: string, op: Record<string, unknown>): Promise<SimulatorState> {
		const res = await this.ask(perm, "POST", "/input", op, 100_000);
		if (!res) return CLOSED;
		return stateOf(await res.json().catch(() => undefined));
	}
}
