// Bundled MCP server "simulator": build, boot, inspect, and drive iOS Simulators (macOS + Xcode)
// and Android Emulators / USB & Wi-Fi Android phones (macOS, Linux, Windows).
//
// Non-intrusive and lazy by design:
//   - Starting the server probes nothing: no Xcode checks, no Android SDK scans, no compiler runs.
//   - Toolchains and helpers are checked/compiled only when an agent calls a simulator tool or the
//     owner opens the Simulator tab in Pine's Code pane.
//   - Live screen frames are captured only while the UI actively polls `/frame` (zero idle burn).
//
// iOS backend (macOS):
//   - Uses `xcrun simctl` for lifecycle/install/launch/URL/logs and a small Swift helper
//     (`mcp/simulator-ios.swift`, compiled on first use into `<dataDir>/simulator/` or loaded from
//     `prebuilt/`) that dynamically loads CoreSimulator + SimulatorKit (Xcode 26 & 27+) to inject
//     touches, swipes, keys, and hardware buttons via IndigoHID without touching the host cursor.
//
// Android backend (macOS, Linux, Windows):
//   - Uses `mcp/simulator-android.ts`: headless Android Emulator via official gRPC over node:http2
//     (`-no-window -grpc`), with automatic ADB fallback for emulators and physical USB/Wi-Fi phones.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import crypto, { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prebuilt } from "../src/prebuilt.ts";
import { SIM_LOOK } from "../src/simulator.ts";
import type { SimulatorChrome, SimulatorDevice, SimulatorOrientation, SimulatorPlatform, SimulatorState } from "../src/simulator-view.ts";
import { type McpContent, type McpTool, onLines, options, serve } from "./lib.ts";
import { AndroidController } from "./simulator-android.ts";

export interface SimulatorOptions {
	/** false for text-only models: omits sim_screenshot image payload hints. Default true. */
	images?: boolean;
	/** Longer edge of screenshots returned to the model / live preview, in pixels. Default 1080. */
	imageSize?: number;
	/** Set by pine: where the compiled iOS Swift helper is cached in pine's home. */
	helperDir?: string;
	/** Set by pine: where the loopback view door file is written (`<dataDir>/simulator-views/<perm>.json`). */
	viewFile?: string;
}

type Run = (file: string, args: string[], ms: number) => Promise<{ code: number; stdout: string; stderr: string }>;

const runProgram: Run = (file, args, ms) =>
	new Promise((resolve) => {
		execFile(file, args, { timeout: ms, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
			resolve({
				code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0,
				stdout: String(stdout ?? ""),
				stderr: String(stderr ?? "") || (err ? err.message : ""),
			}),
		);
	});

const runBuf = (file: string, args: string[], ms = 20_000): Promise<{ code: number; stdout: Buffer; stderr: string }> =>
	new Promise((resolve) => {
		execFile(file, args, { timeout: ms, maxBuffer: 32 * 1024 * 1024, encoding: "buffer" }, (err, stdout, stderr) =>
			resolve({
				code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0,
				stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ""),
				stderr: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? ""),
			}),
		);
	});

export const IOS_HELPER_SOURCE = path.join(import.meta.dirname, "simulator-ios.swift");

/**
 * Compile `mcp/simulator-ios.swift` lazily on first use (or return the prebuilt universal binary
 * carried inside a packed Pine.app). Matches the `buildHelper` contract used by `scripts/helpers.mjs`.
 */
export async function buildIosHelper(dir: string, source: string = IOS_HELPER_SOURCE, run: Run = runProgram): Promise<string> {
	const file = path.join(dir, `pine-simulator-ios-${createHash("sha256").update(fs.readFileSync(source)).digest("hex").slice(0, 12)}`);
	const carried = prebuilt(source, path.basename(file));
	if (carried) return carried;
	if (fs.existsSync(file)) return file;
	const tools = await run("/usr/bin/xcode-select", ["-p"], 10_000);
	if (tools.code !== 0 || !fs.existsSync(tools.stdout.trim())) {
		throw new Error('Xcode command line tools are not installed. Install Xcode (or run "xcode-select --install") to use the iOS Simulator.');
	}
	fs.mkdirSync(dir, { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	const built = await run("/usr/bin/swiftc", ["-swift-version", "5", "-O", "-o", tmp, source], 300_000);
	if (built.code !== 0 || !fs.existsSync(tmp)) {
		fs.rmSync(tmp, { force: true });
		const why = built.stderr.split("\n").filter((l) => /error/i.test(l)).slice(0, 3).join(" | ") || built.stderr.trim().split("\n").slice(-2).join(" | ");
		throw new Error(`Could not build Pine's iOS simulator helper (${why.slice(0, 400) || "swiftc failed"}). Check that Xcode is installed and selected with xcode-select.`);
	}
	fs.renameSync(tmp, file);
	for (const old of fs.readdirSync(dir)) {
		if (old.startsWith("pine-simulator-ios-") && path.join(dir, old) !== file && !old.endsWith(".tmp")) {
			fs.rmSync(path.join(dir, old), { force: true });
		}
	}
	return file;
}

// ---- iOS Simulator Controller (macOS) -----------------------------------------------------------

const ORIENTATION_INDEX: Record<SimulatorOrientation, number> = {
	portrait: 1,
	"portrait-upside-down": 2,
	"landscape-left": 3,
	"landscape-right": 4,
};

function formatIosRuntime(key: string): string {
	const m = /SimRuntime\.([A-Za-z]+)-(\d+)-(\d+)/.exec(key);
	if (m) return `${m[1]} ${m[2]}.${m[3]}`;
	return key.split(".").pop() ?? key;
}

class IosController {
	private readonly helperDir: string;
	private proc?: ChildProcess;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
	private ownedBooted = new Set<string>();

	constructor(helperDir: string) {
		this.helperDir = helperDir;
	}

	private async checkXcode(): Promise<string | undefined> {
		if (process.platform !== "darwin") return "iOS Simulator is only available on macOS with Xcode.";
		const sel = await runProgram("/usr/bin/xcode-select", ["-p"], 5_000);
		const devDir = sel.stdout.trim();
		if (sel.code !== 0 || !devDir || !fs.existsSync(devDir)) {
			return "Xcode is not installed. Install Xcode from the App Store and download an iOS Simulator runtime.";
		}
		if (!devDir.includes(".app/Contents/Developer")) {
			// Command Line Tools only (no Simulator runtime).
			if (!fs.existsSync("/Applications/Xcode.app/Contents/Developer")) {
				return "Full Xcode is required for iOS Simulator (only Command Line Tools are selected). Install Xcode and select it with xcode-select.";
			}
		}
		return undefined;
	}

	async listDevices(): Promise<{ devices: SimulatorDevice[]; missing?: string }> {
		const missing = await this.checkXcode();
		if (missing) return { devices: [], missing };
		const res = await runProgram("/usr/bin/xcrun", ["simctl", "list", "devices", "available", "-j"], 15_000);
		if (res.code !== 0) {
			return { devices: [], missing: res.stderr.trim() || "xcrun simctl failed. Ensure Xcode and an iOS Simulator runtime are installed." };
		}
		let parsed: { devices?: Record<string, Array<{ udid: string; name: string; state: string; isAvailable?: boolean }>> };
		try {
			parsed = JSON.parse(res.stdout);
		} catch {
			return { devices: [], missing: "Could not parse simctl device list." };
		}
		const devices: SimulatorDevice[] = [];
		for (const [runtimeKey, list] of Object.entries(parsed.devices ?? {})) {
			if (!Array.isArray(list)) continue;
			const runtime = formatIosRuntime(runtimeKey);
			for (const d of list) {
				if (d.isAvailable === false || !d.udid || !d.name) continue;
				const lowerState = (d.state ?? "").toLowerCase();
				const state: SimulatorDevice["state"] = lowerState === "booted" ? "booted" : lowerState === "booting" ? "booting" : "shutdown";
				devices.push({
					id: d.udid,
					name: d.name,
					platform: "ios",
					kind: "simulator",
					state,
					runtime,
				});
			}
		}
		// Sort booted first, then iPhones before iPads/other, newest runtime first.
		devices.sort((a, b) => {
			if (a.state !== b.state) return a.state === "booted" ? -1 : b.state === "booted" ? 1 : 0;
			const aPhone = /iphone/i.test(a.name) ? 0 : 1;
			const bPhone = /iphone/i.test(b.name) ? 0 : 1;
			if (aPhone !== bPhone) return aPhone - bPhone;
			return (b.runtime ?? "").localeCompare(a.runtime ?? "") || a.name.localeCompare(b.name);
		});
		if (!devices.length) {
			return { devices: [], missing: "Xcode has no iOS Simulator runtimes installed. Run `xcodebuild -downloadPlatform iOS` or install one in Xcode Settings > Components." };
		}
		return { devices };
	}

	async boot(targetId?: string): Promise<SimulatorDevice> {
		const { devices, missing } = await this.listDevices();
		if (missing && !devices.length) throw new Error(missing);
		const wanted = targetId?.trim();
		const match = wanted
			? devices.find((d) => d.id.toLowerCase() === wanted.toLowerCase() || d.name.toLowerCase() === wanted.toLowerCase())
				?? devices.find((d) => d.name.toLowerCase().includes(wanted.toLowerCase()))
			: devices.find((d) => d.state === "booted") ?? devices[0];
		if (!match) {
			throw new Error(wanted ? `iOS Simulator "${wanted}" not found.` : "No available iOS Simulators found.");
		}
		if (match.state !== "booted") {
			const res = await runProgram("/usr/bin/xcrun", ["simctl", "boot", match.id], 30_000);
			if (res.code !== 0 && !/Unable to boot device in current state: Booted/i.test(res.stderr)) {
				throw new Error(res.stderr.trim() || `Failed to boot iOS Simulator "${match.name}".`);
			}
			this.ownedBooted.add(match.id);
			// Wait for SpringBoard / boot completion so screenshots and IndigoHID work immediately.
			await runProgram("/usr/bin/xcrun", ["simctl", "bootstatus", match.id, "-b"], 90_000);
		}
		return { ...match, state: "booted" };
	}

	async shutdown(udid: string): Promise<void> {
		if (this.proc && this.proc.exitCode === null) {
			await this.ask("drop", { udid }, 2_000).catch(() => {});
		}
		const res = await runProgram("/usr/bin/xcrun", ["simctl", "shutdown", udid], 20_000);
		this.ownedBooted.delete(udid);
		if (res.code !== 0 && !/Unable to shutdown device in current state: Shutdown/i.test(res.stderr)) {
			throw new Error(res.stderr.trim() || `Failed to shut down iOS Simulator ${udid}.`);
		}
	}

	private async ensureHelper(): Promise<ChildProcess> {
		if (this.proc && this.proc.exitCode === null && !this.proc.killed) return this.proc;
		const bin = await buildIosHelper(this.helperDir);
		const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
		this.proc = child;
		onLines(child.stdout, (line) => {
			if (!line.trim()) return;
			let msg: any;
			try {
				msg = JSON.parse(line);
			} catch {
				return;
			}
			const id = typeof msg.id === "number" ? msg.id : undefined;
			if (id === undefined) return;
			const entry = this.pending.get(id);
			if (!entry) return;
			this.pending.delete(id);
			clearTimeout(entry.timer);
			if (msg.ok === true) entry.resolve(msg);
			else entry.reject(new Error(String(msg.error ?? "iOS helper error")));
		});
		const failAll = (reason: string) => {
			if (this.proc === child) this.proc = undefined;
			for (const [id, entry] of this.pending) {
				clearTimeout(entry.timer);
				entry.reject(new Error(reason));
				this.pending.delete(id);
			}
		};
		child.on("exit", (code, sig) => failAll(`iOS helper exited (${sig ?? code ?? "closed"})`));
		child.on("error", (err) => failAll(err.message));
		return child;
	}

	private async ask(cmd: string, payload: Record<string, unknown>, timeoutMs = 15_000): Promise<any> {
		const child = await this.ensureHelper();
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`iOS helper "${cmd}" timed out`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			child.stdin?.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
		});
	}

	async screenshot(udid: string, maxEdge = 900, quality = 0.72): Promise<{ bytes: Buffer; mime: "image/jpeg"; width: number; height: number }> {
		try {
			const r = await this.ask("screenshot", { udid, maxEdge, quality }, 15_000);
			const bytes = Buffer.from(String(r.base64 ?? ""), "base64");
			if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
				return { bytes, mime: "image/jpeg", width: Number(r.width) || 0, height: Number(r.height) || 0 };
			}
		} catch {
			// Fallback to direct xcrun simctl io screenshot if Swift helper failed to compile/run.
		}
		const tmpFile = path.join(os.tmpdir(), `pine-sim-${process.pid}-${crypto.randomBytes(6).toString("hex")}.jpg`);
		try {
			const res = await runBuf("/usr/bin/xcrun", ["simctl", "io", udid, "screenshot", "--type=jpeg", tmpFile], 15_000);
			if (res.code !== 0 || !fs.existsSync(tmpFile)) {
				throw new Error(res.stderr.trim() || `simctl screenshot failed for ${udid}`);
			}
			const bytes = fs.readFileSync(tmpFile);
			if (bytes.length < 16) throw new Error(`simctl screenshot produced empty image for ${udid}`);
			return { bytes, mime: "image/jpeg", width: 0, height: 0 };
		} finally {
			fs.rmSync(tmpFile, { force: true });
		}
	}

	async chrome(udid: string): Promise<{ meta: SimulatorChrome; png: Buffer } | undefined> {
		try {
			const r = await this.ask("chrome", { udid }, 15_000);
			if (!r?.chrome || typeof r.chrome !== "object" || typeof r.base64 !== "string") return undefined;
			const png = Buffer.from(r.base64, "base64");
			if (png.length < 16 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return undefined;
			return { meta: r.chrome as SimulatorChrome, png };
		} catch {
			return undefined;
		}
	}

	async pointer(udid: string, phase: "down" | "move" | "up", xRatio: number, yRatio: number, orientation: SimulatorOrientation = "portrait"): Promise<void> {
		await this.ask("pointer", { udid, phase, x: xRatio, y: yRatio, orientation: ORIENTATION_INDEX[orientation] }, 10_000);
	}

	async tap(udid: string, xRatio: number, yRatio: number, holdMs = 50, orientation: SimulatorOrientation = "portrait"): Promise<void> {
		await this.ask("tap", { udid, x: xRatio, y: yRatio, durationMs: holdMs, orientation: ORIENTATION_INDEX[orientation] }, 15_000);
	}

	async swipe(udid: string, x1: number, y1: number, x2: number, y2: number, durationMs = 300, orientation: SimulatorOrientation = "portrait"): Promise<void> {
		await this.ask("swipe", { udid, x1, y1, x2, y2, durationMs, orientation: ORIENTATION_INDEX[orientation] }, 20_000);
	}

	async typeText(udid: string, text: string, submit = false): Promise<void> {
		await this.ask("text", { udid, text: submit ? `${text}\n` : text }, Math.max(15_000, text.length * 100));
	}

	async key(udid: string, key: string): Promise<void> {
		await this.ask("key", { udid, key }, 10_000);
	}

	async button(udid: string, button: string, currentOrientation: SimulatorOrientation): Promise<SimulatorOrientation> {
		if (button === "shake") {
			await runProgram("/usr/bin/xcrun", ["simctl", "notify_post", udid, "com.apple.UIKit.SimulatorShake"], 5_000);
			return currentOrientation;
		}
		if (button === "rotate_left" || button === "rotate_right") {
			const order: SimulatorOrientation[] = ["portrait", "landscape-right", "portrait-upside-down", "landscape-left"];
			const idx = Math.max(0, order.indexOf(currentOrientation));
			return order[(idx + (button === "rotate_right" ? 1 : 3)) % 4];
		}
		if (button === "back") {
			// iOS has no hardware Back button: swipe from left edge.
			await this.swipe(udid, 0.02, 0.5, 0.65, 0.5, 250, currentOrientation);
			return currentOrientation;
		}
		await this.ask("button", { udid, button }, 10_000);
		return currentOrientation;
	}

	async install(udid: string, appPath: string): Promise<string> {
		const res = await runProgram("/usr/bin/xcrun", ["simctl", "install", udid, appPath], 120_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "simctl install failed");
		return `Installed ${path.basename(appPath)}.`;
	}

	async launch(udid: string, bundleId: string, stop = false): Promise<string> {
		const args = stop ? ["simctl", "terminate", udid, bundleId] : ["simctl", "launch", udid, bundleId];
		const res = await runProgram("/usr/bin/xcrun", args, 30_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || `simctl ${stop ? "terminate" : "launch"} failed`);
		return stop ? `Terminated ${bundleId}.` : `Launched ${bundleId}${res.stdout.trim() ? ` (${res.stdout.trim()})` : ""}.`;
	}

	async openUrl(udid: string, url: string): Promise<void> {
		const res = await runProgram("/usr/bin/xcrun", ["simctl", "openurl", udid, url], 15_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "simctl openurl failed");
	}

	async logs(udid: string, appId?: string, lines = 100): Promise<string> {
		const args = ["simctl", "spawn", udid, "log", "show", "--last", "2m", "--style", "compact"];
		if (appId) args.push("--predicate", `subsystem == "${appId.replace(/"/g, "")}" OR process == "${appId.split(".").pop()?.replace(/"/g, "") ?? ""}"`);
		const res = await runProgram("/usr/bin/xcrun", args, 15_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "simctl log show failed");
		const all = res.stdout.split(/\r?\n/).filter(Boolean);
		const count = Math.max(10, Math.min(lines, 1000));
		return all.slice(-count).join("\n") || "(no recent log entries)";
	}

	cleanup(): void {
		try {
			this.proc?.kill();
		} catch {
			// ignore
		}
		this.proc = undefined;
	}
}

// ---- Unified Simulator Runtime & Loopback View Door ---------------------------------------------

class SimulatorRuntime {
	readonly ios: IosController;
	readonly android: AndroidController;
	readonly imageSize: number;

	active?: SimulatorDevice;
	devices: SimulatorDevice[] = [];
	orientation: SimulatorOrientation = "portrait";
	missing?: { ios?: string; android?: string };
	busy?: string;
	error?: string;

	private frameCache?: { bytes: Buffer; mime: "image/jpeg" | "image/png"; width: number; height: number; at: number };
	private frameInflight?: Promise<{ bytes: Buffer; mime: "image/jpeg" | "image/png"; width: number; height: number } | undefined>;
	private chromeCache?: { deviceId: string; meta: SimulatorChrome; png: Buffer };
	private chromeTriedFor?: string;
	private chromeInflight?: Promise<void>;
	private seq = 0;

	constructor(opts: SimulatorOptions) {
		this.ios = new IosController(opts.helperDir ?? path.join(os.tmpdir(), "pine-simulator"));
		this.android = new AndroidController();
		this.imageSize = Math.max(360, Math.min(Number(opts.imageSize) || 1080, 2048));
	}

	private invalidateFrame(): void {
		this.frameCache = undefined;
	}

	private clearChrome(): void {
		this.chromeCache = undefined;
		this.chromeTriedFor = undefined;
		this.chromeInflight = undefined;
	}

	/** Lazily composite Apple's installed `.devicechrome` once per active iOS simulator (never probes at startup). */
	private async ensureChrome(dev: SimulatorDevice | undefined): Promise<void> {
		if (!dev || dev.platform !== "ios") {
			this.clearChrome();
			return;
		}
		if (this.chromeCache?.deviceId === dev.id || this.chromeTriedFor === dev.id) return;
		if (this.chromeInflight) return this.chromeInflight;
		const id = dev.id;
		this.chromeTriedFor = id;
		this.chromeInflight = (async () => {
			try {
				const loaded = await this.ios.chrome(id);
				if (this.active?.id === id && loaded) {
					this.chromeCache = { deviceId: id, meta: loaded.meta, png: loaded.png };
				}
			} finally {
				this.chromeInflight = undefined;
			}
		})();
		return this.chromeInflight;
	}

	async chromePng(): Promise<Buffer | undefined> {
		const dev = this.active;
		if (!dev || dev.platform !== "ios") return undefined;
		await this.ensureChrome(dev);
		return this.chromeCache?.deviceId === dev.id ? this.chromeCache.png : undefined;
	}

	state(): SimulatorState {
		const chrome = this.active && this.chromeCache?.deviceId === this.active.id ? this.chromeCache.meta : undefined;
		return {
			open: Boolean(this.active),
			...(this.active ? { platform: this.active.platform, device: this.active } : {}),
			devices: this.devices,
			...(this.frameCache?.width && this.frameCache?.height ? { width: this.frameCache.width, height: this.frameCache.height } : {}),
			orientation: this.orientation,
			hasFrame: Boolean(this.frameCache),
			...(chrome ? { chrome } : {}),
			seq: this.seq,
			...(this.busy ? { busy: this.busy } : {}),
			...(this.error ? { error: this.error } : {}),
			...(this.missing ? { missing: this.missing } : {}),
		};
	}

	async refreshDevices(platform: SimulatorPlatform | "all" = "all"): Promise<{ devices: SimulatorDevice[]; missing?: { ios?: string; android?: string } }> {
		const out: SimulatorDevice[] = [];
		const missing: { ios?: string; android?: string } = {};
		if (platform === "all" || platform === "ios") {
			const r = await this.ios.listDevices();
			out.push(...r.devices);
			if (r.missing) missing.ios = r.missing;
		}
		if (platform === "all" || platform === "android") {
			const r = await this.android.listDevices();
			out.push(...r.devices);
			if (r.missing) missing.android = r.missing;
		}
		if (platform === "all") {
			this.devices = out;
			this.missing = Object.keys(missing).length ? missing : undefined;
		} else {
			// Merge refreshed platform without wiping the other platform's list.
			this.devices = [...this.devices.filter((d) => d.platform !== platform), ...out];
			const nextMissing = { ...(this.missing ?? {}) };
			if (missing[platform]) nextMissing[platform] = missing[platform];
			else delete nextMissing[platform];
			this.missing = Object.keys(nextMissing).length ? nextMissing : undefined;
		}
		if (this.active) {
			const still = this.devices.find((d) => d.id === this.active!.id);
			if (still) this.active = still;
			else if (platform === "all" || platform === this.active.platform) {
				if (this.active.platform === "android") this.android.stopMdnsRelay(this.active.id);
				this.active = undefined;
			}
		}
		return { devices: out, missing: Object.keys(missing).length ? missing : undefined };
	}

	private async resolveActive(deviceArg?: string, platformArg?: SimulatorPlatform): Promise<SimulatorDevice> {
		if (!deviceArg && this.active && (!platformArg || this.active.platform === platformArg)) {
			return this.active;
		}
		return this.boot(deviceArg, platformArg);
	}

	async boot(deviceArg?: string, platformArg?: SimulatorPlatform): Promise<SimulatorDevice> {
		this.error = undefined;
		this.busy = deviceArg ? `Booting ${deviceArg}…` : "Booting simulator…";
		try {
			const { devices, missing } = await this.refreshDevices(platformArg ?? "all");
			let platform = platformArg;
			if (!platform && deviceArg) {
				const found = devices.find(
					(d) =>
						d.id.toLowerCase() === deviceArg.toLowerCase() ||
						d.name.toLowerCase() === deviceArg.toLowerCase() ||
						d.id === `avd:${deviceArg}` ||
						d.name.toLowerCase().includes(deviceArg.toLowerCase()),
				);
				if (found) platform = found.platform;
				else if (/^emulator-|^avd:/i.test(deviceArg)) platform = "android";
				else if (/^[0-9a-f-]{36}$/i.test(deviceArg)) platform = "ios";
			}
			if (!platform) {
				// Pick an already-booted device first, else prefer iOS on macOS when available, else Android.
				const booted = devices.find((d) => d.state === "booted");
				if (booted) platform = booted.platform;
				else if (devices.some((d) => d.platform === "ios")) platform = "ios";
				else if (devices.some((d) => d.platform === "android")) platform = "android";
				else {
					const hints = [missing?.ios, missing?.android].filter(Boolean).join(" ");
					throw new Error(hints || "No iOS simulators or Android emulators/devices found.");
				}
			}

			const prev = this.active;
			const dev = platform === "ios" ? await this.ios.boot(deviceArg) : await this.android.boot(deviceArg);
			if (prev && prev.platform === "android" && (dev.platform !== "android" || dev.id !== prev.id)) {
				this.android.stopMdnsRelay(prev.id);
			}
			this.active = dev;
			this.orientation = "portrait";
			this.invalidateFrame();
			this.clearChrome();
			await this.refreshDevices(dev.platform).catch(() => {});
			this.active = dev;
			if (dev.platform === "ios") await this.ensureChrome(dev);
			return dev;
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
			throw e;
		} finally {
			this.busy = undefined;
		}
	}

	async shutdown(deviceArg?: string): Promise<string> {
		const target = deviceArg
			? this.devices.find((d) => d.id === deviceArg || d.name === deviceArg) ?? this.active
			: this.active;
		if (!target) throw new Error("No active simulator to shut down.");
		this.busy = `Shutting down ${target.name}…`;
		try {
			if (target.platform === "ios") await this.ios.shutdown(target.id);
			else await this.android.shutdown(target.id);
			if (this.active?.id === target.id) {
				this.active = undefined;
				this.invalidateFrame();
				this.clearChrome();
			}
			await this.refreshDevices(target.platform).catch(() => {});
			return `Shut down ${target.name}.`;
		} finally {
			this.busy = undefined;
		}
	}

	async capture(maxEdge = this.imageSize, force = false): Promise<{ bytes: Buffer; mime: "image/jpeg" | "image/png"; width: number; height: number } | undefined> {
		const dev = this.active;
		if (!dev) return undefined;
		if (!force && this.frameCache && Date.now() - this.frameCache.at < 16) {
			return this.frameCache;
		}
		if (this.frameInflight) return this.frameInflight;
		this.frameInflight = (async () => {
			try {
				const frame = dev.platform === "ios" ? await this.ios.screenshot(dev.id, maxEdge, force ? 0.82 : 0.72) : await this.android.screenshot(dev.id, maxEdge, force);
				this.frameCache = { ...frame, at: Date.now() };
				this.seq++;
				this.error = undefined;
				return this.frameCache;
			} catch (e) {
				this.error = e instanceof Error ? e.message : String(e);
				return undefined;
			} finally {
				this.frameInflight = undefined;
			}
		})();
		return this.frameInflight;
	}

	private async toRatio(x: number, y: number, normalized = false): Promise<{ rx: number; ry: number }> {
		if (normalized) return { rx: Math.min(Math.max(x, 0), 1), ry: Math.min(Math.max(y, 0), 1) };
		let w = this.frameCache?.width ?? 0;
		let h = this.frameCache?.height ?? 0;
		if (!w || !h) {
			const f = await this.capture(this.imageSize, true);
			w = f?.width ?? 0;
			h = f?.height ?? 0;
		}
		if (!w || !h) throw new Error("Take a screenshot first so pixel coordinates can be mapped to the device screen.");
		return { rx: Math.min(Math.max(x / w, 0), 1), ry: Math.min(Math.max(y / h, 0), 1) };
	}

	async tap(x: number, y: number, opts?: { holdMs?: number; normalized?: boolean; device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		const { rx, ry } = await this.toRatio(x, y, opts?.normalized);
		const holdMs = Number(opts?.holdMs) > 0 ? Number(opts?.holdMs) : 50;
		if (dev.platform === "ios") await this.ios.tap(dev.id, rx, ry, holdMs, this.orientation);
		else await this.android.tap(dev.id, rx, ry, holdMs);
		this.invalidateFrame();
		return `Tapped (${Math.round(rx * 100)}%, ${Math.round(ry * 100)}%) on ${dev.name}.`;
	}

	async swipe(x1: number, y1: number, x2: number, y2: number, opts?: { durationMs?: number; normalized?: boolean; device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		const p1 = await this.toRatio(x1, y1, opts?.normalized);
		const p2 = await this.toRatio(x2, y2, opts?.normalized);
		const durationMs = Number(opts?.durationMs) > 0 ? Number(opts?.durationMs) : 300;
		if (dev.platform === "ios") await this.ios.swipe(dev.id, p1.rx, p1.ry, p2.rx, p2.ry, durationMs, this.orientation);
		else await this.android.swipe(dev.id, p1.rx, p1.ry, p2.rx, p2.ry, durationMs);
		this.invalidateFrame();
		return `Swiped on ${dev.name}.`;
	}

	async typeText(text: string, opts?: { submit?: boolean; device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		if (dev.platform === "ios") await this.ios.typeText(dev.id, text, opts?.submit === true);
		else await this.android.typeText(dev.id, text, opts?.submit === true);
		this.invalidateFrame();
		return `Typed ${text.length} character${text.length === 1 ? "" : "s"} on ${dev.name}.`;
	}

	async pressKey(key: string, opts?: { device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		if (dev.platform === "ios") await this.ios.key(dev.id, key);
		else await this.android.key(dev.id, key);
		this.invalidateFrame();
		return `Pressed ${key} on ${dev.name}.`;
	}

	async button(button: string, opts?: { device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		if (dev.platform === "ios") this.orientation = await this.ios.button(dev.id, button, this.orientation);
		else this.orientation = await this.android.button(dev.id, button, this.orientation);
		this.invalidateFrame();
		return `Pressed ${button} on ${dev.name}.`;
	}

	async install(appPath: string, opts?: { device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const resolved = path.resolve(appPath);
		if (!fs.existsSync(resolved)) throw new Error(`App path not found: ${resolved}`);
		const inferred: SimulatorPlatform | undefined = opts?.platform ?? (/\.apk$/i.test(resolved) ? "android" : /\.app$/i.test(resolved) ? "ios" : undefined);
		const dev = await this.resolveActive(opts?.device, inferred);
		const msg = dev.platform === "ios" ? await this.ios.install(dev.id, resolved) : await this.android.install(dev.id, resolved);
		this.invalidateFrame();
		return `${msg} (${dev.name})`;
	}

	async launch(appId: string, opts?: { stop?: boolean; device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		const msg = dev.platform === "ios" ? await this.ios.launch(dev.id, appId, opts?.stop === true) : await this.android.launch(dev.id, appId, opts?.stop === true);
		this.invalidateFrame();
		return `${msg} (${dev.name})`;
	}

	async openUrl(url: string, opts?: { device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		if (dev.platform === "ios") await this.ios.openUrl(dev.id, url);
		else await this.android.openUrl(dev.id, url);
		this.invalidateFrame();
		return `Opened ${url} on ${dev.name}.`;
	}

	async logs(opts?: { app?: string; lines?: number; device?: string; platform?: SimulatorPlatform }): Promise<string> {
		const dev = await this.resolveActive(opts?.device, opts?.platform);
		return dev.platform === "ios" ? this.ios.logs(dev.id, opts?.app, opts?.lines) : this.android.logs(dev.id, opts?.app, opts?.lines);
	}

	async pointer(phase: "down" | "move" | "up", xRatio: number, yRatio: number): Promise<void> {
		const dev = this.active;
		if (!dev) return;
		if (dev.platform === "ios") await this.ios.pointer(dev.id, phase, xRatio, yRatio, this.orientation);
		else await this.android.pointer(dev.id, phase, xRatio, yRatio);
		this.invalidateFrame();
	}

	async handleOwnerOp(op: Record<string, any>): Promise<SimulatorState> {
		const action = String(op?.do ?? "");
		try {
			this.error = undefined;
			if (action === "boot" || action === "select") {
				const platform = op.platform === "ios" || op.platform === "android" ? op.platform : undefined;
				await this.boot(typeof op.id === "string" ? op.id : undefined, platform);
				await this.capture(this.imageSize, true);
			} else if (action === "shutdown") {
				await this.shutdown(typeof op.id === "string" ? op.id : undefined);
			} else if (action === "refresh") {
				await this.refreshDevices("all");
			} else if (action === "pointer_down" || action === "pointer_move" || action === "pointer_up") {
				const phase = action === "pointer_down" ? "down" : action === "pointer_move" ? "move" : "up";
				await this.pointer(phase, Number(op.x), Number(op.y));
			} else if (action === "tap") {
				await this.tap(Number(op.x), Number(op.y), { holdMs: Number(op.holdMs) || 50, normalized: true });
			} else if (action === "swipe") {
				await this.swipe(Number(op.x1), Number(op.y1), Number(op.x2), Number(op.y2), { durationMs: Number(op.durationMs) || 260, normalized: true });
			} else if (action === "text" && typeof op.text === "string" && op.text) {
				await this.typeText(op.text, { submit: op.submit === true });
			} else if (action === "key" && typeof op.key === "string" && op.key) {
				await this.pressKey(op.key);
			} else if (action === "button" && typeof op.button === "string" && op.button) {
				await this.button(op.button);
			} else if (action === "open_url" && typeof op.url === "string" && op.url.trim()) {
				await this.openUrl(op.url.trim());
			}
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
		}
		return this.state();
	}

	cleanup(): void {
		this.ios.cleanup();
		this.android.cleanup();
	}
}

// ---- Loopback HTTP door (for daemon -> Code pane UI) --------------------------------------------

function startSimulatorDoor(file: string, runtime: SimulatorRuntime): () => void {
	const token = crypto.randomBytes(32).toString("hex");
	const server = http.createServer(async (req, res) => {
		if (req.headers.authorization !== `Bearer ${token}`) {
			res.writeHead(401).end();
			return;
		}
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const json = (status: number, body: unknown) => {
			res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
		};
		try {
			if (req.method === "GET" && url.pathname === "/state") {
				return json(200, runtime.state());
			}
			if (req.method === "GET" && url.pathname === "/devices") {
				await runtime.refreshDevices("all");
				return json(200, runtime.state());
			}
			if (req.method === "GET" && url.pathname === "/frame") {
				const frame = await runtime.capture(runtime.imageSize);
				if (!frame) return void res.writeHead(204).end();
				res.writeHead(200, { "content-type": frame.mime, "cache-control": "no-store" }).end(frame.bytes);
				return;
			}
			if (req.method === "GET" && url.pathname === "/chrome") {
				const png = await runtime.chromePng();
				if (!png) return void res.writeHead(204).end();
				res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=300" }).end(png);
				return;
			}
			if (req.method === "POST" && url.pathname === "/input") {
				const chunks: Buffer[] = [];
				let size = 0;
				for await (const c of req) {
					size += c.length;
					if (size > 1_000_000) return json(413, { error: "body too large" });
					chunks.push(c);
				}
				const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
				const next = await runtime.handleOwnerOp(body);
				return json(200, next);
			}
			res.writeHead(404).end();
		} catch (e) {
			json(500, { error: e instanceof Error ? e.message : String(e) });
		}
	});
	server.listen(0, "127.0.0.1", () => {
		const addr = server.address();
		if (!addr || typeof addr === "string") return;
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ port: addr.port, token }), { mode: 0o600 });
		fs.renameSync(tmp, file);
	});
	return () => {
		try {
			server.close();
		} catch {
			// ignore
		}
		try {
			fs.rmSync(file, { force: true });
		} catch {
			// ignore
		}
	};
}

// ---- MCP Tool definitions -----------------------------------------------------------------------

const PLATFORM_PROP = { type: "string", enum: ["ios", "android"], description: "Target platform (optional if a device is already active or named)" };
const DEVICE_PROP = { type: "string", description: "Device UDID, Android serial, AVD name, or simulator name (optional once booted)" };

function buildTools(runtime: SimulatorRuntime, images: boolean): McpTool[] {
	const readOnly = { readOnlyHint: true };
	const list: McpTool[] = [
		{
			name: "sim_devices",
			description: "List available iOS simulators, Android emulators (AVDs), and connected USB/Wi-Fi Android phones.",
			inputSchema: {
				type: "object",
				properties: {
					platform: { type: "string", enum: ["all", "ios", "android"], description: "Filter by platform (default all)" },
				},
			},
			annotations: readOnly,
			async handler(args) {
				const p = args.platform === "ios" || args.platform === "android" ? args.platform : "all";
				const { devices, missing } = await runtime.refreshDevices(p);
				const lines: string[] = [];
				if (runtime.active) lines.push(`Active: ${runtime.active.name} [${runtime.active.platform}/${runtime.active.kind}, ${runtime.active.id}]`);
				if (devices.length) {
					for (const d of devices) {
						const extra = [d.platform, d.kind, d.state, d.runtime, d.wifi ? "wi-fi" : undefined].filter(Boolean).join(", ");
						lines.push(`- ${d.name} (${d.id}) [${extra}]`);
					}
				} else {
					lines.push("No simulators or devices found.");
				}
				if (missing?.ios) lines.push(`iOS note: ${missing.ios}`);
				if (missing?.android) lines.push(`Android note: ${missing.android}`);
				return lines.join("\n");
			},
		},
		{
			name: "sim_boot",
			description: "Boot or attach to an iOS Simulator, Android Emulator (headless), or connected Android phone and show it in the Simulator pane.",
			inputSchema: {
				type: "object",
				properties: {
					device: DEVICE_PROP,
					platform: PLATFORM_PROP,
				},
			},
			async handler(args) {
				const dev = await runtime.boot(typeof args.device === "string" ? args.device : undefined, args.platform === "ios" || args.platform === "android" ? args.platform : undefined);
				const frame = await runtime.capture(runtime.imageSize, true);
				const text = `Ready: ${dev.name} (${dev.platform} ${dev.kind}, id: ${dev.id})${frame?.width && frame?.height ? ` — screen ${frame.width}x${frame.height}` : ""}.`;
				if (images && frame) {
					return [{ type: "text", text }, { type: "image", data: frame.bytes.toString("base64"), mimeType: frame.mime }];
				}
				return text;
			},
		},
		{
			name: "sim_shutdown",
			description: "Shut down a booted iOS Simulator or Android Emulator (never shuts down physical phones).",
			inputSchema: {
				type: "object",
				properties: { device: DEVICE_PROP },
			},
			async handler(args) {
				return runtime.shutdown(typeof args.device === "string" ? args.device : undefined);
			},
		},
		{
			name: "sim_screenshot",
			description: "Capture the current simulator or phone screen. Use its pixel dimensions for sim_tap and sim_swipe coordinates.",
			inputSchema: {
				type: "object",
				properties: { device: DEVICE_PROP, platform: PLATFORM_PROP },
			},
			annotations: readOnly,
			async handler(args) {
				if (!runtime.active || args.device || args.platform) {
					await runtime.boot(typeof args.device === "string" ? args.device : undefined, args.platform === "ios" || args.platform === "android" ? args.platform : undefined);
				}
				const frame = await runtime.capture(runtime.imageSize, true);
				if (!frame) throw new Error(runtime.error || "Failed to capture simulator screenshot.");
				const dev = runtime.active!;
				const text = `${dev.name} (${dev.platform}, ${frame.width}x${frame.height} px)`;
				return images
					? [{ type: "text", text }, { type: "image", data: frame.bytes.toString("base64"), mimeType: frame.mime }]
					: text;
			},
		},
		{
			name: "sim_tap",
			description: "Tap at pixel coordinates (x, y) from the last sim_screenshot. Use holdMs for a long press.",
			inputSchema: {
				type: "object",
				required: ["x", "y"],
				properties: {
					x: { type: "number", description: "Pixels from left edge of last screenshot" },
					y: { type: "number", description: "Pixels from top edge of last screenshot" },
					holdMs: { type: "number", description: "Optional press duration in ms (e.g. 600 for long press)" },
					device: DEVICE_PROP,
				},
			},
			async handler(args) {
				return runtime.tap(Number(args.x), Number(args.y), { holdMs: Number(args.holdMs) || 50, device: typeof args.device === "string" ? args.device : undefined });
			},
		},
		{
			name: "sim_swipe",
			description: "Swipe or scroll from (x, y) to (to_x, to_y) in screenshot pixel coordinates.",
			inputSchema: {
				type: "object",
				required: ["x", "y", "to_x", "to_y"],
				properties: {
					x: { type: "number", description: "Start x in pixels" },
					y: { type: "number", description: "Start y in pixels" },
					to_x: { type: "number", description: "End x in pixels" },
					to_y: { type: "number", description: "End y in pixels" },
					durationMs: { type: "number", description: "Swipe duration in ms (default 300)" },
					device: DEVICE_PROP,
				},
			},
			async handler(args) {
				return runtime.swipe(Number(args.x), Number(args.y), Number(args.to_x), Number(args.to_y), {
					durationMs: Number(args.durationMs) || 300,
					device: typeof args.device === "string" ? args.device : undefined,
				});
			},
		},
		{
			name: "sim_type",
			description: "Type text into the focused input field on the active simulator or phone.",
			inputSchema: {
				type: "object",
				required: ["text"],
				properties: {
					text: { type: "string", description: "Literal text to type" },
					submit: { type: "boolean", description: "Press Return/Enter after typing" },
					device: DEVICE_PROP,
				},
			},
			async handler(args) {
				return runtime.typeText(String(args.text ?? ""), { submit: args.submit === true, device: typeof args.device === "string" ? args.device : undefined });
			},
		},
		{
			name: "sim_button",
			description: "Press a hardware or navigation button (home, back, recents, lock, volume_up, volume_down, rotate_left, rotate_right, shake).",
			inputSchema: {
				type: "object",
				required: ["button"],
				properties: {
					button: {
						type: "string",
						enum: ["home", "back", "recents", "lock", "volume_up", "volume_down", "rotate_left", "rotate_right", "shake"],
						description: "Button or device action",
					},
					device: DEVICE_PROP,
				},
			},
			async handler(args) {
				return runtime.button(String(args.button ?? ""), { device: typeof args.device === "string" ? args.device : undefined });
			},
		},
		{
			name: "sim_install",
			description: "Install a built app (.app bundle for iOS Simulator, .apk for Android) onto the active device.",
			inputSchema: {
				type: "object",
				required: ["path"],
				properties: {
					path: { type: "string", description: "Absolute or workspace path to .app or .apk" },
					device: DEVICE_PROP,
					platform: PLATFORM_PROP,
				},
			},
			async handler(args) {
				return runtime.install(String(args.path ?? ""), {
					device: typeof args.device === "string" ? args.device : undefined,
					platform: args.platform === "ios" || args.platform === "android" ? args.platform : undefined,
				});
			},
		},
		{
			name: "sim_launch",
			description: "Launch (or stop with stop: true) an app by iOS bundle ID or Android package/activity name.",
			inputSchema: {
				type: "object",
				required: ["app"],
				properties: {
					app: { type: "string", description: "Bundle ID (e.g. com.apple.mobilesafari) or Android package[/Activity]" },
					stop: { type: "boolean", description: "Terminate/force-stop the app instead of launching" },
					device: DEVICE_PROP,
					platform: PLATFORM_PROP,
				},
			},
			async handler(args) {
				return runtime.launch(String(args.app ?? ""), {
					stop: args.stop === true,
					device: typeof args.device === "string" ? args.device : undefined,
					platform: args.platform === "ios" || args.platform === "android" ? args.platform : undefined,
				});
			},
		},
		{
			name: "sim_open_url",
			description: "Open a URL or custom deep link on the active iOS Simulator or Android device.",
			inputSchema: {
				type: "object",
				required: ["url"],
				properties: {
					url: { type: "string", description: "URL or app deep link (e.g. https://... or myapp://...)" },
					device: DEVICE_PROP,
					platform: PLATFORM_PROP,
				},
			},
			async handler(args) {
				return runtime.openUrl(String(args.url ?? ""), {
					device: typeof args.device === "string" ? args.device : undefined,
					platform: args.platform === "ios" || args.platform === "android" ? args.platform : undefined,
				});
			},
		},
		{
			name: "sim_logs",
			description: "Read recent device or app logs (iOS unified log or Android logcat).",
			inputSchema: {
				type: "object",
				properties: {
					app: { type: "string", description: "Optional bundle ID / Android package filter" },
					lines: { type: "number", description: "Number of recent lines (default 100, max 1000)" },
					device: DEVICE_PROP,
					platform: PLATFORM_PROP,
				},
			},
			annotations: readOnly,
			async handler(args) {
				return runtime.logs({
					app: typeof args.app === "string" ? args.app : undefined,
					lines: Number(args.lines) || 100,
					device: typeof args.device === "string" ? args.device : undefined,
					platform: args.platform === "ios" || args.platform === "android" ? args.platform : undefined,
				});
			},
		},
	];
	// Keep SIM_LOOK in sync with readOnlyHint annotations.
	for (const t of list) {
		if (SIM_LOOK.includes(t.name)) t.annotations = { ...(t.annotations ?? {}), readOnlyHint: true };
	}
	return list;
}

// ---- Entrypoint ---------------------------------------------------------------------------------

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
	const opts = options<SimulatorOptions>();
	const runtime = new SimulatorRuntime(opts);
	const closeDoor = opts.viewFile ? startSimulatorDoor(opts.viewFile, runtime) : undefined;
	const cleanup = () => {
		closeDoor?.();
		runtime.cleanup();
	};
	process.on("exit", cleanup);
	process.on("SIGTERM", () => {
		cleanup();
		process.exit(0);
	});
	process.on("SIGINT", () => {
		cleanup();
		process.exit(0);
	});
	serve(
		{
			name: "pine-simulator",
			version: "1.0.0",
			instructions: "Control local iOS Simulators (macOS + Xcode) and Android Emulators or USB/Wi-Fi phones. Call sim_boot first (or sim_devices to inspect available targets), then sim_screenshot before sim_tap/sim_swipe.",
		},
		buildTools(runtime, opts.images !== false),
	);
}
