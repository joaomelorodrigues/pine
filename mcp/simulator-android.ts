// Pure Node.js Android Emulator & USB/Wi-Fi device backend for Pine's bundled "simulator" MCP server.
// Zero external dependencies:
//   - Lazy SDK discovery (ANDROID_HOME, ANDROID_SDK_ROOT, OS default folders, PATH) — never runs until used.
//   - Headless Android Emulator control via Google's official gRPC EmulatorController over node:http2
//     (matching Android Studio's embedded emulator) with a tiny hand-coded protobuf wire encoder/decoder.
//   - Automatic ADB fallback for emulators without gRPC AND for physical USB/Wi-Fi Android phones.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http2 from "node:http2";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SimulatorDevice, SimulatorOrientation } from "../src/simulator-view.ts";

export interface AndroidToolchain {
	sdk?: string;
	adb?: string;
	emulator?: string;
}

export interface AndroidFrame {
	bytes: Buffer;
	mime: "image/jpeg" | "image/png";
	width: number;
	height: number;
}

interface GrpcEndpoint {
	port: number;
	token?: string;
}

const isWin = process.platform === "win32";
const exe = (name: string) => (isWin ? `${name}.exe` : name);

function exec(file: string, args: string[], ms = 30_000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
	return new Promise((resolve) => {
		execFile(file, args, { timeout: ms, maxBuffer: 32 * 1024 * 1024, encoding: "buffer" }, (err, stdout, stderr) => {
			resolve({
				code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0,
				stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ""),
				stderr: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? ""),
			});
		});
	});
}

function whichOnPath(name: string): string | undefined {
	const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
	for (const d of dirs) {
		const candidate = path.join(d, exe(name));
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			return candidate;
		} catch {
			// continue
		}
	}
	return undefined;
}

/** Lazy Android SDK / adb / emulator lookup. Never called until the owner or agent asks for Android. */
export function findAndroidToolchain(env: NodeJS.ProcessEnv = process.env): AndroidToolchain {
	const candidates = [
		env.ANDROID_HOME,
		env.ANDROID_SDK_ROOT,
		process.platform === "darwin" ? path.join(os.homedir(), "Library", "Android", "sdk") : undefined,
		process.platform === "linux" ? path.join(os.homedir(), "Android", "Sdk") : undefined,
		process.platform === "win32" && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Android", "Sdk") : undefined,
	].filter((p): p is string => Boolean(p));

	let sdk: string | undefined;
	let adb: string | undefined;
	let emulator: string | undefined;

	for (const dir of candidates) {
		try {
			if (!fs.existsSync(dir)) continue;
			const a = path.join(dir, "platform-tools", exe("adb"));
			const e = path.join(dir, "emulator", exe("emulator"));
			if (!adb && fs.existsSync(a)) {
				adb = a;
				sdk ??= dir;
			}
			if (!emulator && fs.existsSync(e)) {
				emulator = e;
				sdk ??= dir;
			}
		} catch {
			// ignore unreadable candidate
		}
	}

	adb ??= whichOnPath("adb");
	emulator ??= whichOnPath("emulator");
	return { sdk, adb, emulator };
}

export function androidMissingHint(tc: AndroidToolchain): string | undefined {
	if (tc.adb || tc.emulator) return undefined;
	return "Android SDK not found (no adb or emulator). Install Android Studio or Android Command-Line Tools and set ANDROID_HOME.";
}

// ---- Minimal protobuf wire encoder/decoder for EmulatorController gRPC --------------------------

function encodeVarint(value: number | bigint): Buffer {
	let v = typeof value === "bigint" ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(Math.trunc(value)));
	const bytes: number[] = [];
	do {
		let b = Number(v & 0x7fn);
		v >>= 7n;
		if (v > 0n) b |= 0x80;
		bytes.push(b);
	} while (v > 0n);
	return Buffer.from(bytes);
}

function pbVarint(field: number, value: number | bigint): Buffer {
	return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function pbBytes(field: number, payload: Buffer): Buffer {
	return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(payload.length), payload]);
}

function pbString(field: number, value: string): Buffer {
	return pbBytes(field, Buffer.from(value, "utf8"));
}

function pbFloat(field: number, value: number): Buffer {
	const buf = Buffer.allocUnsafe(4);
	buf.writeFloatLE(value, 0);
	return Buffer.concat([encodeVarint((field << 3) | 5), buf]);
}

function decodeVarint(buf: Buffer, offset: number): { value: number; next: number } {
	let result = 0n;
	let shift = 0n;
	let i = offset;
	while (i < buf.length) {
		const b = buf[i++];
		result |= BigInt(b & 0x7f) << shift;
		if ((b & 0x80) === 0) break;
		shift += 7n;
	}
	return { value: Number(result), next: i };
}

function skipField(buf: Buffer, offset: number, wire: number): number {
	if (wire === 0) return decodeVarint(buf, offset).next;
	if (wire === 1) return offset + 8;
	if (wire === 2) {
		const { value, next } = decodeVarint(buf, offset);
		return next + value;
	}
	if (wire === 5) return offset + 4;
	return buf.length;
}

/** Decode ImageFormat { format=1, width=2, height=3 } */
function decodeImageFormat(buf: Buffer): { format: number; width: number; height: number } {
	let i = 0;
	let format = 0;
	let width = 0;
	let height = 0;
	while (i < buf.length) {
		const tag = decodeVarint(buf, i);
		const field = tag.value >>> 3;
		const wire = tag.value & 7;
		i = tag.next;
		if (wire === 0 && (field === 1 || field === 2 || field === 3)) {
			const v = decodeVarint(buf, i);
			i = v.next;
			if (field === 1) format = v.value;
			else if (field === 2) width = v.value;
			else if (field === 3) height = v.value;
		} else {
			i = skipField(buf, i, wire);
		}
	}
	return { format, width, height };
}

/** Decode Image { format=1 (ImageFormat), image=3 (bytes) } */
function decodeImageReply(buf: Buffer): { format: number; width: number; height: number; image: Buffer } {
	let i = 0;
	let format = 0;
	let width = 0;
	let height = 0;
	let image = Buffer.alloc(0);
	while (i < buf.length) {
		const tag = decodeVarint(buf, i);
		const field = tag.value >>> 3;
		const wire = tag.value & 7;
		i = tag.next;
		if (field === 1 && wire === 2) {
			const len = decodeVarint(buf, i);
			const sub = buf.subarray(len.next, len.next + len.value);
			const parsed = decodeImageFormat(sub);
			format = parsed.format;
			width = parsed.width;
			height = parsed.height;
			i = len.next + len.value;
		} else if (field === 3 && wire === 2) {
			const len = decodeVarint(buf, i);
			image = Buffer.from(buf.subarray(len.next, len.next + len.value));
			i = len.next + len.value;
		} else {
			i = skipField(buf, i, wire);
		}
	}
	return { format, width, height, image };
}

function grpcFrame(msg: Buffer): Buffer {
	const header = Buffer.allocUnsafe(5);
	header[0] = 0; // uncompressed
	header.writeUInt32BE(msg.length, 1);
	return Buffer.concat([header, msg]);
}

function grpcUnary(endpoint: GrpcEndpoint, method: string, payload: Buffer, timeoutMs = 10_000): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const client = http2.connect(`http://127.0.0.1:${endpoint.port}`);
		let settled = false;
		const done = (err: Error | null, data?: Buffer) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				client.close();
			} catch {
				// ignore
			}
			if (err) reject(err);
			else resolve(data ?? Buffer.alloc(0));
		};
		const timer = setTimeout(() => done(new Error(`gRPC ${method} timed out`)), timeoutMs);
		client.on("error", (e) => done(e));

		const headers: http2.OutgoingHttpHeaders = {
			":method": "POST",
			":path": `/android.emulation.control.EmulatorController/${method}`,
			"content-type": "application/grpc",
			te: "trailers",
		};
		if (endpoint.token) headers.authorization = `Bearer ${endpoint.token}`;

		const req = client.request(headers);
		const chunks: Buffer[] = [];
		let grpcStatus = "0";
		let grpcMessage = "";
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("trailers", (t) => {
			if (t["grpc-status"] !== undefined) grpcStatus = String(t["grpc-status"]);
			if (t["grpc-message"] !== undefined) grpcMessage = decodeURIComponent(String(t["grpc-message"]));
		});
		req.on("response", (h) => {
			if (h["grpc-status"] !== undefined) grpcStatus = String(h["grpc-status"]);
			if (h["grpc-message"] !== undefined) grpcMessage = decodeURIComponent(String(h["grpc-message"]));
		});
		req.on("error", (e) => done(e));
		req.on("end", () => {
			if (grpcStatus !== "0") return done(new Error(`gRPC error ${grpcStatus}: ${grpcMessage || method}`));
			const raw = Buffer.concat(chunks);
			if (raw.length < 5) return done(null, Buffer.alloc(0));
			const len = raw.readUInt32BE(1);
			done(null, raw.subarray(5, 5 + len));
		});
		req.end(grpcFrame(payload));
	});
}

// ---- Running emulator gRPC discovery ------------------------------------------------------------

function runningIniDir(): string {
	if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Caches", "TemporaryItems", "avd", "running");
	if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? os.homedir(), "Temp", "avd", "running");
	const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;
	return path.join(runtime, "avd", "running");
}

function discoverGrpcEndpoints(): Map<string, GrpcEndpoint> {
	const map = new Map<string, GrpcEndpoint>();
	const dir = runningIniDir();
	let files: string[];
	try {
		files = fs.readdirSync(dir).filter((f) => /^pid_\d+\.ini$/.test(f));
	} catch {
		return map;
	}
	for (const file of files) {
		try {
			const text = fs.readFileSync(path.join(dir, file), "utf8");
			const kv: Record<string, string> = {};
			for (const line of text.split(/\r?\n/)) {
				const eq = line.indexOf("=");
				if (eq > 0) kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
			}
			const port = Number(kv["grpc.port"]);
			if (!Number.isInteger(port) || port <= 0) continue;
			const ep: GrpcEndpoint = { port, token: kv["grpc.token"] || undefined };
			if (kv["port.serial"]) map.set(`emulator-${kv["port.serial"]}`, ep);
			if (kv["avd.id"]) map.set(kv["avd.id"], ep);
			if (kv["avd.name"]) map.set(kv["avd.name"], ep);
		} catch {
			// ignore stale ini
		}
	}
	return map;
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const port = (srv.address() as net.AddressInfo).port;
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

function parsePngSize(buf: Buffer): { width: number; height: number } {
	if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
		return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
	}
	return { width: 0, height: 0 };
}

function parseJpegSize(buf: Buffer): { width: number; height: number } {
	if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return { width: 0, height: 0 };
	let i = 2;
	while (i + 9 < buf.length) {
		if (buf[i] !== 0xff) break;
		const marker = buf[i + 1];
		const len = buf.readUInt16BE(i + 2);
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
			return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
		}
		if (len < 2) break;
		i += 2 + len;
	}
	return { width: 0, height: 0 };
}

// ---- AndroidController --------------------------------------------------------------------------

export class AndroidController {
	private owned = new Map<string, { proc: ChildProcess; grpcPort: number; avd: string }>();
	private grpcBySerial = new Map<string, GrpcEndpoint>();
	private screenSize = new Map<string, { width: number; height: number }>();
	private activePointer = new Map<string, { x: number; y: number; at: number }>();

	toolchain(): AndroidToolchain {
		return findAndroidToolchain();
	}

	async listDevices(): Promise<{ devices: SimulatorDevice[]; missing?: string }> {
		const tc = this.toolchain();
		const missing = androidMissingHint(tc);
		if (missing) return { devices: [], missing };

		const devices: SimulatorDevice[] = [];
		const runningAvds = new Set<string>();

		// 1. Live adb devices (running emulators + USB/Wi-Fi phones)
		if (tc.adb) {
			const res = await exec(tc.adb, ["devices", "-l"], 10_000);
			if (res.code === 0) {
				const lines = res.stdout.toString("utf8").split(/\r?\n/).slice(1);
				for (const raw of lines) {
					const line = raw.trim();
					if (!line) continue;
					const parts = line.split(/\s+/);
					const serial = parts[0];
					const status = parts[1];
					if (!serial || status !== "device") continue;
					const modelMatch = /\bmodel:(\S+)/.exec(line);
					const isEmu = serial.startsWith("emulator-");
					const isWifi = !isEmu && (serial.includes(":") || serial.includes("_adb-tls-connect"));
					let name = modelMatch ? modelMatch[1].replace(/_/g, " ") : serial;
					if (isEmu) {
						const avdRes = await exec(tc.adb, ["-s", serial, "emu", "avd", "name"], 4_000);
						const avdLine = avdRes.stdout.toString("utf8").split(/\r?\n/)[0]?.trim();
						if (avdLine && !avdLine.startsWith("KO:")) {
							name = avdLine;
							runningAvds.add(avdLine);
						}
					}
					devices.push({
						id: serial,
						name,
						platform: "android",
						kind: isEmu ? "emulator" : "device",
						state: "booted",
						model: modelMatch ? modelMatch[1].replace(/_/g, " ") : undefined,
						...(isWifi ? { wifi: true } : {}),
					});
				}
			}
		}

		// 2. Installed AVDs (stopped ones)
		if (tc.emulator) {
			const res = await exec(tc.emulator, ["-list-avds"], 10_000);
			if (res.code === 0) {
				for (const raw of res.stdout.toString("utf8").split(/\r?\n/)) {
					const avd = raw.trim();
					if (!avd || avd.startsWith("INFO") || avd.startsWith("WARNING") || runningAvds.has(avd)) continue;
					devices.push({
						id: `avd:${avd}`,
						name: avd,
						platform: "android",
						kind: "emulator",
						state: "shutdown",
					});
				}
			}
		}

		return { devices };
	}

	private grpcFor(serial: string): GrpcEndpoint | undefined {
		const cached = this.grpcBySerial.get(serial);
		if (cached) return cached;
		const discovered = discoverGrpcEndpoints();
		const ep = discovered.get(serial);
		if (ep) this.grpcBySerial.set(serial, ep);
		return ep;
	}

	async boot(targetId?: string): Promise<SimulatorDevice> {
		const tc = this.toolchain();
		const missing = androidMissingHint(tc);
		if (missing) throw new Error(missing);

		const { devices } = await this.listDevices();
		const wanted = targetId?.trim();

		// Already running emulator or physical phone?
		const booted = wanted
			? devices.find((d) => d.state === "booted" && (d.id === wanted || d.name === wanted || `avd:${d.name}` === wanted))
			: devices.find((d) => d.state === "booted");
		if (booted) return booted;

		// Stopped AVD to launch headlessly with gRPC enabled.
		const avdDev = wanted
			? devices.find((d) => d.state === "shutdown" && (d.id === wanted || d.name === wanted || d.id === `avd:${wanted}`))
			: devices.find((d) => d.state === "shutdown");
		if (!avdDev) {
			throw new Error(wanted ? `Android device or AVD "${wanted}" not found.` : "No Android AVDs or connected devices found. Create an AVD in Android Studio's Device Manager or plug in a phone with USB debugging.");
		}
		if (!tc.emulator || !tc.adb) throw new Error("Both Android emulator and adb are required to boot an AVD.");

		const grpcPort = await freePort();
		const before = new Set((await this.listDevices()).devices.filter((d) => d.state === "booted").map((d) => d.id));
		const proc = spawn(
			tc.emulator,
			["-avd", avdDev.name, "-no-window", "-no-audio", "-no-boot-anim", "-grpc", String(grpcPort)],
			{ stdio: "ignore", detached: false },
		);
		let exited: string | undefined;
		proc.on("exit", (code) => {
			exited = `emulator exited with code ${code ?? "unknown"}`;
		});

		const deadline = Date.now() + 90_000;
		let serial: string | undefined;
		while (Date.now() < deadline) {
			if (exited) throw new Error(`Failed to boot Android AVD "${avdDev.name}": ${exited}`);
			const cur = await this.listDevices();
			const appeared = cur.devices.find((d) => d.state === "booted" && (!before.has(d.id) || d.name === avdDev.name));
			if (appeared) {
				const bootProp = await exec(tc.adb, ["-s", appeared.id, "shell", "getprop", "sys.boot_completed"], 4_000);
				if (bootProp.stdout.toString("utf8").trim() === "1") {
					serial = appeared.id;
					this.owned.set(serial, { proc, grpcPort, avd: avdDev.name });
					this.grpcBySerial.set(serial, { port: grpcPort });
					return appeared;
				}
			}
			await delay(1000);
		}
		try {
			proc.kill();
		} catch {
			// ignore
		}
		throw new Error(`Timed out waiting for Android AVD "${avdDev.name}" to boot.`);
	}

	async shutdown(serial: string): Promise<void> {
		if (!serial.startsWith("emulator-")) {
			throw new Error("Refusing to shut down a physical Android phone — disconnect it instead.");
		}
		const tc = this.toolchain();
		if (tc.adb) await exec(tc.adb, ["-s", serial, "emu", "kill"], 10_000);
		const owned = this.owned.get(serial);
		if (owned) {
			try {
				owned.proc.kill();
			} catch {
				// ignore
			}
			this.owned.delete(serial);
		}
		this.grpcBySerial.delete(serial);
		this.screenSize.delete(serial);
	}

	/** Shut down any emulators that Pine itself booted when the MCP server closes. */
	cleanup(): void {
		for (const { proc } of this.owned.values()) {
			try {
				proc.kill();
			} catch {
				// ignore
			}
		}
		this.owned.clear();
	}

	async screenshot(serial: string, maxEdge = 1080): Promise<AndroidFrame> {
		// Prefer gRPC getScreenshot (fast, scaled in-emulator, zero adb overhead) when available.
		const ep = this.grpcFor(serial);
		if (ep) {
			try {
				// ImageFormat: format=1 (PNG=0, RGB888=1, RGBA8888=2), width=2, height=3
				// Request PNG (format=0) so browsers render it directly without raw RGB conversion.
				const req = Buffer.concat([pbVarint(1, 0), pbVarint(2, 0), pbVarint(3, Math.min(maxEdge, 1440))]);
				const reply = decodeImageReply(await grpcUnary(ep, "getScreenshot", req, 6_000));
				if (reply.image.length > 8) {
					const dims = reply.width && reply.height ? { width: reply.width, height: reply.height } : parsePngSize(reply.image);
					if (dims.width > 0 && dims.height > 0) this.screenSize.set(serial, dims);
					return { bytes: reply.image, mime: "image/png", width: dims.width, height: dims.height };
				}
			} catch {
				// Fall through to adb screencap
				this.grpcBySerial.delete(serial);
			}
		}

		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "exec-out", "screencap", "-p"], 12_000);
		if (res.code !== 0 || res.stdout.length < 16) {
			throw new Error(res.stderr.trim() || `adb screencap failed on ${serial}`);
		}
		const mime: "image/png" | "image/jpeg" = res.stdout[0] === 0xff && res.stdout[1] === 0xd8 ? "image/jpeg" : "image/png";
		const dims = mime === "image/png" ? parsePngSize(res.stdout) : parseJpegSize(res.stdout);
		if (dims.width > 0 && dims.height > 0) this.screenSize.set(serial, dims);
		return { bytes: res.stdout, mime, width: dims.width, height: dims.height };
	}

	private async deviceDims(serial: string): Promise<{ width: number; height: number }> {
		const cached = this.screenSize.get(serial);
		if (cached && cached.width > 0 && cached.height > 0) return cached;
		const tc = this.toolchain();
		if (tc.adb) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "wm", "size"], 5_000);
			const m = /(\d+)x(\d+)/.exec(res.stdout.toString("utf8"));
			if (m) {
				const dims = { width: Number(m[1]), height: Number(m[2]) };
				this.screenSize.set(serial, dims);
				return dims;
			}
		}
		const shot = await this.screenshot(serial);
		return { width: shot.width || 1080, height: shot.height || 2400 };
	}

	async pointer(serial: string, phase: "down" | "move" | "up", xRatio: number, yRatio: number): Promise<void> {
		const dims = await this.deviceDims(serial);
		const x = Math.round(Math.min(Math.max(xRatio, 0), 1) * dims.width);
		const y = Math.round(Math.min(Math.max(yRatio, 0), 1) * dims.height);
		const ep = this.grpcFor(serial);
		if (ep) {
			try {
				const pressure = phase === "up" ? 0 : 1;
				const msg = pbBytes(1, Buffer.concat([pbVarint(1, x), pbVarint(2, y), pbVarint(3, 0), pbVarint(4, pressure)]));
				await grpcUnary(ep, "sendTouch", msg, 4_000);
				return;
			} catch {
				this.grpcBySerial.delete(serial);
			}
		}
		// ADB fallback (physical phones / non-gRPC emulators): record start on down and emit tap or swipe on up.
		if (phase === "down") {
			this.activePointer.set(serial, { x: xRatio, y: yRatio, at: Date.now() });
			return;
		}
		if (phase === "move") return;
		const start = this.activePointer.get(serial);
		this.activePointer.delete(serial);
		if (!start) return this.tap(serial, xRatio, yRatio, 50);
		const dist = Math.hypot((xRatio - start.x) * dims.width, (yRatio - start.y) * dims.height);
		const elapsed = Math.max(60, Math.min(Date.now() - start.at, 2000));
		if (dist < 14) await this.tap(serial, xRatio, yRatio, elapsed);
		else await this.swipe(serial, start.x, start.y, xRatio, yRatio, elapsed);
	}

	async tap(serial: string, xRatio: number, yRatio: number, holdMs = 50): Promise<void> {
		const dims = await this.deviceDims(serial);
		const x = Math.round(Math.min(Math.max(xRatio, 0), 1) * dims.width);
		const y = Math.round(Math.min(Math.max(yRatio, 0), 1) * dims.height);

		const ep = this.grpcFor(serial);
		if (ep) {
			try {
				// Touch { x=1, y=2, identifier=3, pressure=4 }; TouchEvent { touches=1 (repeated Touch) }
				const down = pbBytes(1, Buffer.concat([pbVarint(1, x), pbVarint(2, y), pbVarint(3, 0), pbVarint(4, 1)]));
				const up = pbBytes(1, Buffer.concat([pbVarint(1, x), pbVarint(2, y), pbVarint(3, 0), pbVarint(4, 0)]));
				await grpcUnary(ep, "sendTouch", down, 4_000);
				await delay(Math.max(20, Math.min(holdMs, 10_000)));
				await grpcUnary(ep, "sendTouch", up, 4_000);
				return;
			} catch {
				this.grpcBySerial.delete(serial);
			}
		}

		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const args = holdMs > 200
			? ["-s", serial, "shell", "input", "swipe", String(x), String(y), String(x), String(y), String(Math.min(holdMs, 10_000))]
			: ["-s", serial, "shell", "input", "tap", String(x), String(y)];
		const res = await exec(tc.adb, args, 10_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "adb tap failed");
	}

	async swipe(serial: string, x1Ratio: number, y1Ratio: number, x2Ratio: number, y2Ratio: number, durationMs = 300): Promise<void> {
		const dims = await this.deviceDims(serial);
		const x1 = Math.round(Math.min(Math.max(x1Ratio, 0), 1) * dims.width);
		const y1 = Math.round(Math.min(Math.max(y1Ratio, 0), 1) * dims.height);
		const x2 = Math.round(Math.min(Math.max(x2Ratio, 0), 1) * dims.width);
		const y2 = Math.round(Math.min(Math.max(y2Ratio, 0), 1) * dims.height);
		const ms = Math.max(50, Math.min(durationMs, 5000));

		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "shell", "input", "swipe", String(x1), String(y1), String(x2), String(y2), String(ms)], 15_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "adb swipe failed");
	}

	async typeText(serial: string, text: string, submit = false): Promise<void> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		// Android's `input text` treats `%s` as space and requires escaping shell metacharacters.
		const lines = text.split(/\r?\n/);
		for (let i = 0; i < lines.length; i++) {
			const seg = lines[i];
			if (seg.length > 0) {
				const escaped = seg
					.replace(/\\/g, "\\\\")
					.replace(/([&|;<>()$`"'*?[\]#~=%])/g, "\\$1")
					.replace(/ /g, "%s");
				const res = await exec(tc.adb, ["-s", serial, "shell", "input", "text", escaped], 10_000);
				if (res.code !== 0) throw new Error(res.stderr.trim() || "adb input text failed");
			}
			if (i < lines.length - 1 || submit) {
				await exec(tc.adb, ["-s", serial, "shell", "input", "keyevent", "66"], 5_000);
			}
		}
	}

	async key(serial: string, key: string): Promise<void> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const codes: Record<string, number> = {
			enter: 66,
			return: 66,
			backspace: 67,
			delete: 112,
			escape: 111,
			esc: 111,
			tab: 61,
			space: 62,
			arrowup: 19,
			up: 19,
			arrowdown: 20,
			down: 20,
			arrowleft: 21,
			left: 21,
			arrowright: 22,
			right: 22,
		};
		const code = codes[key.toLowerCase()];
		if (code !== undefined) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "input", "keyevent", String(code)], 5_000);
			if (res.code !== 0) throw new Error(res.stderr.trim() || `adb keyevent ${code} failed`);
			return;
		}
		if (key.length === 1) {
			await this.typeText(serial, key, false);
			return;
		}
		throw new Error(`Unsupported Android key: ${key}`);
	}

	async button(serial: string, button: string, currentOrientation: SimulatorOrientation): Promise<SimulatorOrientation> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");

		if (button === "rotate_left" || button === "rotate_right") {
			const order: SimulatorOrientation[] = ["portrait", "landscape-right", "portrait-upside-down", "landscape-left"];
			const idx = Math.max(0, order.indexOf(currentOrientation));
			const nextIdx = (idx + (button === "rotate_right" ? 1 : 3)) % 4;
			const next = order[nextIdx];
			const ep = this.grpcFor(serial);
			if (ep) {
				try {
					// PhysicalModelValue { target=1 (ROTATION=1), value=3 (ParameterValue { data=1 (repeated float: [0,0,deg]) }) }
					const zDeg = nextIdx * 90;
					const pv = Buffer.concat([pbFloat(1, 0), pbFloat(1, 0), pbFloat(1, zDeg)]);
					const req = Buffer.concat([pbVarint(1, 1), pbBytes(3, pv)]);
					await grpcUnary(ep, "setPhysicalModel", req, 4_000);
				} catch {
					// fall through to adb rotation
				}
			}
			await exec(tc.adb, ["-s", serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0"], 5_000);
			await exec(tc.adb, ["-s", serial, "shell", "settings", "put", "system", "user_rotation", String(nextIdx)], 5_000);
			this.screenSize.delete(serial);
			return next;
		}

		const keycodes: Record<string, number> = {
			home: 3,
			back: 4,
			recents: 187,
			lock: 26,
			power: 26,
			volume_up: 24,
			volume_down: 25,
			menu: 82,
		};
		const code = keycodes[button];
		if (code === undefined) throw new Error(`Unsupported Android button: ${button}`);
		const res = await exec(tc.adb, ["-s", serial, "shell", "input", "keyevent", String(code)], 5_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || `adb button ${button} failed`);
		return currentOrientation;
	}

	async install(serial: string, apkPath: string): Promise<string> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "install", "-r", apkPath], 120_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.toString("utf8").trim() || "adb install failed");
		return res.stdout.toString("utf8").trim() || "Installed.";
	}

	async launch(serial: string, appId: string, stop = false): Promise<string> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		if (stop) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "am", "force-stop", appId], 10_000);
			if (res.code !== 0) throw new Error(res.stderr.trim() || "adb force-stop failed");
			return `Stopped ${appId}.`;
		}
		if (appId.includes("/")) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "am", "start", "-n", appId], 10_000);
			if (res.code !== 0) throw new Error(res.stderr.trim() || "adb am start failed");
			return `Launched ${appId}.`;
		}
		const res = await exec(tc.adb, ["-s", serial, "shell", "monkey", "-p", appId, "-c", "android.intent.category.LAUNCHER", "1"], 10_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.toString("utf8").trim() || `Failed to launch ${appId}`);
		return `Launched ${appId}.`;
	}

	async openUrl(serial: string, url: string): Promise<void> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url], 10_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "adb open URL failed");
	}

	async logs(serial: string, appId?: string, lines = 100): Promise<string> {
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const count = Math.max(10, Math.min(lines, 1000));
		const args = ["-s", serial, "logcat", "-d", "-t", String(count)];
		if (appId) {
			const pidRes = await exec(tc.adb, ["-s", serial, "shell", "pidof", "-s", appId], 4_000);
			const pid = pidRes.stdout.toString("utf8").trim();
			if (/^\d+$/.test(pid)) args.push(`--pid=${pid}`);
		}
		const res = await exec(tc.adb, args, 10_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "adb logcat failed");
		return res.stdout.toString("utf8").trim() || "(no log entries)";
	}
}
