// Pure Node.js Android Emulator & USB/Wi-Fi device backend for Pine's bundled "simulator" MCP server.
// Zero external dependencies:
//   - Lazy SDK discovery (ANDROID_HOME, ANDROID_SDK_ROOT, OS default folders, PATH) — never runs until used.
//   - Hardware-accelerated hidden-window AVD boot (`-qt-hide-window -gpu host`, matching Android Studio's
//     embedded emulator, with automatic `-no-window` fallback on headless machines without GPU).
//   - Persistent HTTP/2 gRPC connection to Google's official `EmulatorController` (`streamScreenshot`
//     event-driven frame push + `sendTouch` / `sendKey` / `setPhysicalModel`), with automatic idle stream
//     teardown and ADB fallback for physical USB/Wi-Fi Android phones.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http2 from "node:http2";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SimulatorDevice, SimulatorOrientation } from "../src/simulator-view.ts";
import { AndroidMdnsRelay } from "./simulator-mdns.ts";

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

interface StreamState {
	stream: http2.ClientHttp2Stream;
	maxEdge: number;
	latest?: AndroidFrame & { seq: number; at: number };
	waiters: Array<(frame: AndroidFrame | undefined) => void>;
	idleTimer?: ReturnType<typeof setTimeout>;
	closed: boolean;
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
// Field numbers match Google's `android.emulation.control.EmulatorController` (`emulator_controller.proto`):
//   ImageFormat { format=1 (PNG=0, RGBA8888=1, RGB888=2), rotation=2, width=3, height=4, display=5 }
//   Image       { format=1, width=2 (deprecated), height=3 (deprecated), image=4 (bytes), seq=5 }
//   Touch       { x=1, y=2, identifier=3, pressure=4 }; TouchEvent { touches=1, display=2 }
//   KeyboardEvent { codeType=1, eventType=2 (keydown=0, keyup=1, keypress=2), keyCode=3, key=4, text=5 }
//   PhysicalModelValue { target=1 (ROTATION=1), status=2, value=3 (ParameterValue { data=1 packed float }), interpolation=4 }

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

function pbPackedFloats(field: number, values: number[]): Buffer {
	const buf = Buffer.allocUnsafe(values.length * 4);
	for (let i = 0; i < values.length; i++) buf.writeFloatLE(values[i], i * 4);
	return pbBytes(field, buf);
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

/** Decode ImageFormat { format=1, rotation=2, width=3, height=4 } */
export function decodeImageFormat(buf: Buffer): { format: number; width: number; height: number } {
	let i = 0;
	let format = 0;
	let width = 0;
	let height = 0;
	while (i < buf.length) {
		const tag = decodeVarint(buf, i);
		const field = tag.value >>> 3;
		const wire = tag.value & 7;
		i = tag.next;
		if (wire === 0 && (field === 1 || field === 3 || field === 4)) {
			const v = decodeVarint(buf, i);
			i = v.next;
			if (field === 1) format = v.value;
			else if (field === 3) width = v.value;
			else if (field === 4) height = v.value;
		} else {
			i = skipField(buf, i, wire);
		}
	}
	return { format, width, height };
}

/** Decode Image { format=1 (ImageFormat), width=2, height=3, image=4 (bytes), seq=5 } */
export function decodeImageReply(buf: Buffer): { format: number; width: number; height: number; image: Buffer; seq: number } {
	let i = 0;
	let format = 0;
	let width = 0;
	let height = 0;
	let seq = 0;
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
			if (parsed.width > 0) width = parsed.width;
			if (parsed.height > 0) height = parsed.height;
			i = len.next + len.value;
		} else if (field === 2 && wire === 0) {
			const v = decodeVarint(buf, i);
			if (!width && v.value > 0) width = v.value;
			i = v.next;
		} else if (field === 3 && wire === 0) {
			const v = decodeVarint(buf, i);
			if (!height && v.value > 0) height = v.value;
			i = v.next;
		} else if (field === 4 && wire === 2) {
			const len = decodeVarint(buf, i);
			image = Buffer.from(buf.subarray(len.next, len.next + len.value));
			i = len.next + len.value;
		} else if (field === 5 && wire === 0) {
			const v = decodeVarint(buf, i);
			seq = v.value;
			i = v.next;
		} else {
			i = skipField(buf, i, wire);
		}
	}
	return { format, width, height, image, seq };
}

/** Encode ImageFormat { format=0 (PNG), width=maxEdge, height=maxEdge }. Emulator preserves aspect ratio within bounds. */
export function encodeImageFormatPng(maxEdge: number): Buffer {
	const bound = Math.max(240, Math.min(Math.round(maxEdge) || 900, 1440));
	// PNG=0 is proto3 default so field 1 can be omitted or set explicitly; width=3, height=4.
	return Buffer.concat([pbVarint(3, bound), pbVarint(4, bound)]);
}

function grpcFrame(msg: Buffer): Buffer {
	const header = Buffer.allocUnsafe(5);
	header[0] = 0; // uncompressed
	header.writeUInt32BE(msg.length, 1);
	return Buffer.concat([header, msg]);
}

function grpcHeaders(endpoint: GrpcEndpoint, method: string): http2.OutgoingHttpHeaders {
	const headers: http2.OutgoingHttpHeaders = {
		":method": "POST",
		":path": `/android.emulation.control.EmulatorController/${method}`,
		"content-type": "application/grpc",
		te: "trailers",
	};
	if (endpoint.token) headers.authorization = `Bearer ${endpoint.token}`;
	return headers;
}

// ---- Running emulator gRPC discovery ------------------------------------------------------------

function runningIniDirs(): string[] {
	const dirs = new Set<string>();
	if (process.platform === "darwin") {
		dirs.add(path.join(os.homedir(), "Library", "Caches", "TemporaryItems", "avd", "running"));
	} else if (process.platform === "win32") {
		if (process.env.LOCALAPPDATA) dirs.add(path.join(process.env.LOCALAPPDATA, "Temp", "avd", "running"));
		dirs.add(path.join(os.tmpdir(), "avd", "running"));
	} else {
		const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;
		dirs.add(path.join(runtime, "avd", "running"));
		dirs.add(path.join(os.tmpdir(), "avd", "running"));
	}
	return [...dirs];
}

function discoverGrpcEndpoints(): Map<string, GrpcEndpoint> {
	const map = new Map<string, GrpcEndpoint>();
	for (const dir of runningIniDirs()) {
		let files: string[];
		try {
			files = fs.readdirSync(dir).filter((f) => /^pid_\d+\.ini$/.test(f));
		} catch {
			continue;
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

// W3C KeyboardEvent.key names accepted by Android EmulatorController.sendKey (instant <2ms, no adb spawn).
const GRPC_BUTTON_KEYS: Record<string, string> = {
	home: "GoHome",
	back: "GoBack",
	recents: "AppSwitch",
	lock: "Power",
	power: "Power",
	volume_up: "AudioVolumeUp",
	volume_down: "AudioVolumeDown",
};

const GRPC_SPECIAL_KEYS: Record<string, string> = {
	enter: "Enter",
	return: "Enter",
	backspace: "Backspace",
	delete: "Delete",
	escape: "Escape",
	esc: "Escape",
	tab: "Tab",
	arrowup: "ArrowUp",
	up: "ArrowUp",
	arrowdown: "ArrowDown",
	down: "ArrowDown",
	arrowleft: "ArrowLeft",
	left: "ArrowLeft",
	arrowright: "ArrowRight",
	right: "ArrowRight",
};

// ---- AndroidController --------------------------------------------------------------------------

export class AndroidController {
	private owned = new Map<string, { proc: ChildProcess; grpcPort: number; avd: string }>();
	private grpcBySerial = new Map<string, GrpcEndpoint>();
	private sessions = new Map<string, { endpoint: GrpcEndpoint; client: http2.ClientHttp2Session }>();
	private streams = new Map<string, StreamState>();
	/** Physical device resolution (from `wm size`), kept separate from scaled screenshot dimensions so touch coordinates stay exact. */
	private displaySize = new Map<string, { width: number; height: number }>();
	/** Last observed frame orientation (`width > height`) so touch mapping adapts cleanly when rotated. */
	private lastFrameLandscape = new Map<string, boolean>();
	private activePointer = new Map<string, { x: number; y: number; at: number }>();
	private mdnsRelays = new Map<string, AndroidMdnsRelay>();

	toolchain(): AndroidToolchain {
		return findAndroidToolchain();
	}

	/** Start the best-effort LAN → emulator mDNS relay for an active emulator (never physical phones). */
	ensureMdnsRelay(serial: string): void {
		if (!serial.startsWith("emulator-") || this.mdnsRelays.has(serial)) return;
		const tc = this.toolchain();
		if (!tc.adb) return;
		const relay = new AndroidMdnsRelay(tc.adb, serial);
		this.mdnsRelays.set(serial, relay);
		relay.start();
	}

	stopMdnsRelay(serial: string): void {
		const relay = this.mdnsRelays.get(serial);
		if (!relay) return;
		this.mdnsRelays.delete(serial);
		relay.stop();
	}

	stopAllMdnsRelays(): void {
		for (const relay of this.mdnsRelays.values()) relay.stop();
		this.mdnsRelays.clear();
	}

	private grpcFor(serial: string): GrpcEndpoint | undefined {
		const cached = this.grpcBySerial.get(serial);
		if (cached) return cached;
		if (!serial.startsWith("emulator-")) return undefined;
		const discovered = discoverGrpcEndpoints();
		const ep = discovered.get(serial);
		if (ep) this.grpcBySerial.set(serial, ep);
		return ep;
	}

	/** Reuse one persistent HTTP/2 session per emulator so touch & frame RPCs skip TCP/H2 handshakes. */
	private sessionFor(serial: string, ep: GrpcEndpoint): http2.ClientHttp2Session {
		const existing = this.sessions.get(serial);
		if (
			existing &&
			existing.endpoint.port === ep.port &&
			existing.endpoint.token === ep.token &&
			!existing.client.closed &&
			!existing.client.destroyed
		) {
			return existing.client;
		}
		this.dropSession(serial);
		const client = http2.connect(`http://127.0.0.1:${ep.port}`);
		client.on("error", () => {
			if (this.sessions.get(serial)?.client === client) this.dropSession(serial);
		});
		client.on("close", () => {
			if (this.sessions.get(serial)?.client === client) this.dropSession(serial);
		});
		this.sessions.set(serial, { endpoint: ep, client });
		return client;
	}

	private dropSession(serial: string): void {
		this.stopStream(serial);
		const cur = this.sessions.get(serial);
		if (cur) {
			this.sessions.delete(serial);
			try {
				cur.client.close();
			} catch {
				// ignore
			}
		}
	}

	private grpcUnary(serial: string, ep: GrpcEndpoint, method: string, payload: Buffer, timeoutMs = 8_000): Promise<Buffer> {
		return new Promise((resolve, reject) => {
			let client: http2.ClientHttp2Session;
			try {
				client = this.sessionFor(serial, ep);
			} catch (e) {
				return reject(e);
			}
			let settled = false;
			let req: http2.ClientHttp2Stream;
			const done = (err: Error | null, data?: Buffer) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (err) reject(err);
				else resolve(data ?? Buffer.alloc(0));
			};
			const timer = setTimeout(() => {
				try {
					req?.close(http2.constants.NGHTTP2_CANCEL);
				} catch {
					// ignore
				}
				done(new Error(`gRPC ${method} timed out`));
			}, timeoutMs);

			try {
				req = client.request(grpcHeaders(ep, method));
			} catch (e) {
				this.dropSession(serial);
				return done(e instanceof Error ? e : new Error(String(e)));
			}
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
			req.on("error", (e) => {
				this.dropSession(serial);
				done(e);
			});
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

	private stopStream(serial: string): void {
		const st = this.streams.get(serial);
		if (!st) return;
		this.streams.delete(serial);
		st.closed = true;
		if (st.idleTimer) clearTimeout(st.idleTimer);
		try {
			st.stream.close(http2.constants.NGHTTP2_CANCEL);
		} catch {
			// ignore
		}
		for (const w of st.waiters.splice(0)) w(st.latest);
	}

	private touchStreamIdle(serial: string, st: StreamState): void {
		if (st.idleTimer) clearTimeout(st.idleTimer);
		// Tear down the screenshot stream automatically when the UI stops polling (zero idle CPU).
		st.idleTimer = setTimeout(() => {
			if (this.streams.get(serial) === st) this.stopStream(serial);
		}, 5_000);
	}

	/** Open an event-driven `streamScreenshot` subscription that pushes PNG frames only when the screen changes. */
	private ensureStream(serial: string, ep: GrpcEndpoint, maxEdge: number): StreamState | undefined {
		const bound = Math.max(240, Math.min(Math.round(maxEdge) || 900, 1440));
		const existing = this.streams.get(serial);
		if (existing && !existing.closed && existing.maxEdge === bound) {
			this.touchStreamIdle(serial, existing);
			return existing;
		}
		if (existing) this.stopStream(serial);

		let client: http2.ClientHttp2Session;
		let stream: http2.ClientHttp2Stream;
		try {
			client = this.sessionFor(serial, ep);
			stream = client.request(grpcHeaders(ep, "streamScreenshot"));
		} catch {
			this.dropSession(serial);
			return undefined;
		}

		const st: StreamState = { stream, maxEdge: bound, waiters: [], closed: false };
		this.streams.set(serial, st);
		this.touchStreamIdle(serial, st);

		let pending: Buffer = Buffer.alloc(0);
		const finish = () => {
			if (this.streams.get(serial) === st) this.streams.delete(serial);
			st.closed = true;
			if (st.idleTimer) clearTimeout(st.idleTimer);
			for (const w of st.waiters.splice(0)) w(st.latest);
		};

		stream.on("data", (chunk: Buffer) => {
			if (st.closed) return;
			pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
			while (pending.length >= 5) {
				const compressed = pending[0];
				const len = pending.readUInt32BE(1);
				if (len > 24_000_000) {
					this.stopStream(serial);
					return;
				}
				if (pending.length < 5 + len) break;
				const body = pending.subarray(5, 5 + len);
				pending = pending.subarray(5 + len);
				if (compressed !== 0) continue;
				const reply = decodeImageReply(body);
				if (reply.image.length > 8) {
					const dims = reply.width > 0 && reply.height > 0 ? { width: reply.width, height: reply.height } : parsePngSize(reply.image);
					if (dims.width > 0 && dims.height > 0) this.lastFrameLandscape.set(serial, dims.width > dims.height);
					const frame: AndroidFrame & { seq: number; at: number } = {
						bytes: reply.image,
						mime: "image/png",
						width: dims.width,
						height: dims.height,
						seq: reply.seq,
						at: Date.now(),
					};
					st.latest = frame;
					for (const w of st.waiters.splice(0)) w(frame);
				}
			}
		});
		stream.on("error", finish);
		stream.on("close", finish);
		stream.on("end", finish);
		stream.end(grpcFrame(encodeImageFormatPng(bound)));
		return st;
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

	private spawnAvd(emulatorBin: string, avdName: string, grpcPort: number, headlessFallback: boolean): ChildProcess {
		// Use `-qt-hide-window -gpu host` (same as Android Studio's embedded emulator) so Android renders on
		// the host GPU instead of dropping to slow SwiftShader CPU rendering as `-no-window` does.
		const args = headlessFallback
			? ["-avd", avdName, "-no-window", "-gpu", "swiftshader_indirect", "-no-audio", "-no-boot-anim", "-grpc", String(grpcPort)]
			: ["-avd", avdName, "-qt-hide-window", "-gpu", "host", "-no-audio", "-no-boot-anim", "-grpc", String(grpcPort)];
		return spawn(emulatorBin, args, { stdio: "ignore", detached: false });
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
		if (booted) {
			if (booted.id.startsWith("emulator-")) this.ensureMdnsRelay(booted.id);
			return booted;
		}

		// Stopped AVD to launch with hidden window + GPU acceleration + gRPC enabled.
		const avdDev = wanted
			? devices.find((d) => d.state === "shutdown" && (d.id === wanted || d.name === wanted || d.id === `avd:${wanted}`))
			: devices.find((d) => d.state === "shutdown");
		if (!avdDev) {
			throw new Error(wanted ? `Android device or AVD "${wanted}" not found.` : "No Android AVDs or connected devices found. Create an AVD in Android Studio's Device Manager or plug in a phone with USB debugging.");
		}
		if (!tc.emulator || !tc.adb) throw new Error("Both Android emulator and adb are required to boot an AVD.");

		const grpcPort = await freePort();
		const before = new Set((await this.listDevices()).devices.filter((d) => d.state === "booted").map((d) => d.id));
		let usedFallback = false;
		let proc = this.spawnAvd(tc.emulator, avdDev.name, grpcPort, false);
		let exited: string | undefined;
		const bindExit = (p: ChildProcess) => {
			exited = undefined;
			p.on("exit", (code) => {
				exited = `emulator exited with code ${code ?? "unknown"}`;
			});
		};
		bindExit(proc);

		const startedAt = Date.now();
		const deadline = startedAt + 90_000;
		while (Date.now() < deadline) {
			if (exited) {
				// On headless boxes without a GPU or Qt display, retry once with `-no-window -gpu swiftshader_indirect`.
				if (!usedFallback && Date.now() - startedAt < 12_000) {
					usedFallback = true;
					proc = this.spawnAvd(tc.emulator, avdDev.name, grpcPort, true);
					bindExit(proc);
					await delay(500);
					continue;
				}
				throw new Error(`Failed to boot Android AVD "${avdDev.name}": ${exited}`);
			}
			const cur = await this.listDevices();
			const appeared = cur.devices.find((d) => d.state === "booted" && (!before.has(d.id) || d.name === avdDev.name));
			if (appeared) {
				const bootProp = await exec(tc.adb, ["-s", appeared.id, "shell", "getprop", "sys.boot_completed"], 4_000);
				if (bootProp.stdout.toString("utf8").trim() === "1") {
					const serial = appeared.id;
					this.owned.set(serial, { proc, grpcPort, avd: avdDev.name });
					// Prefer discovered ini endpoint (in case the emulator wrote a token), else our explicit port.
					const iniEp = discoverGrpcEndpoints().get(serial);
					this.grpcBySerial.set(serial, iniEp ?? { port: grpcPort });
					this.ensureMdnsRelay(serial);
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
		this.stopMdnsRelay(serial);
		this.dropSession(serial);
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
		this.displaySize.delete(serial);
		this.lastFrameLandscape.delete(serial);
	}

	/** Shut down any emulators that Pine itself booted when the MCP server closes. */
	cleanup(): void {
		this.stopAllMdnsRelays();
		for (const serial of [...this.sessions.keys()]) this.dropSession(serial);
		for (const { proc } of this.owned.values()) {
			try {
				proc.kill();
			} catch {
				// ignore
			}
		}
		this.owned.clear();
	}

	async screenshot(serial: string, maxEdge = 900, fresh = false): Promise<AndroidFrame> {
		const ep = this.grpcFor(serial);
		if (ep) {
			// 1. Prefer persistent event-driven `streamScreenshot` (<1 ms from RAM whenever frames are flowing).
			if (!fresh) {
				const st = this.ensureStream(serial, ep, maxEdge);
				if (st) {
					if (st.latest) return st.latest;
					const first = await new Promise<AndroidFrame | undefined>((resolve) => {
						const t = setTimeout(() => {
							const idx = st.waiters.indexOf(onFrame);
							if (idx >= 0) st.waiters.splice(idx, 1);
							resolve(st.latest);
						}, 2_000);
						const onFrame = (f: AndroidFrame | undefined) => {
							clearTimeout(t);
							resolve(f);
						};
						st.waiters.push(onFrame);
					});
					if (first) return first;
				}
			}

			// 2. Fallback to unary `getScreenshot` on the persistent HTTP/2 session.
			try {
				const reply = decodeImageReply(await this.grpcUnary(serial, ep, "getScreenshot", encodeImageFormatPng(maxEdge), 6_000));
				if (reply.image.length > 8) {
					const dims = reply.width > 0 && reply.height > 0 ? { width: reply.width, height: reply.height } : parsePngSize(reply.image);
					if (dims.width > 0 && dims.height > 0) this.lastFrameLandscape.set(serial, dims.width > dims.height);
					return { bytes: reply.image, mime: "image/png", width: dims.width, height: dims.height };
				}
			} catch {
				// Re-discover endpoint in case token/port refreshed; do not permanently drop gRPC on transient errors.
				this.dropSession(serial);
				const refreshed = discoverGrpcEndpoints().get(serial);
				if (refreshed) this.grpcBySerial.set(serial, refreshed);
			}
		}

		// 3. ADB fallback for physical USB/Wi-Fi phones (or emulators started without gRPC).
		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "exec-out", "screencap", "-p"], 12_000);
		if (res.code !== 0 || res.stdout.length < 16) {
			throw new Error(res.stderr.trim() || `adb screencap failed on ${serial}`);
		}
		const mime: "image/png" | "image/jpeg" = res.stdout[0] === 0xff && res.stdout[1] === 0xd8 ? "image/jpeg" : "image/png";
		const dims = mime === "image/png" ? parsePngSize(res.stdout) : parseJpegSize(res.stdout);
		if (dims.width > 0 && dims.height > 0) this.lastFrameLandscape.set(serial, dims.width > dims.height);
		return { bytes: res.stdout, mime, width: dims.width, height: dims.height };
	}

	/** Physical screen dimensions for touch coordinate mapping, adapted to current portrait/landscape orientation. */
	private async deviceDims(serial: string): Promise<{ width: number; height: number }> {
		let base = this.displaySize.get(serial);
		if (!base) {
			const tc = this.toolchain();
			if (tc.adb) {
				const res = await exec(tc.adb, ["-s", serial, "shell", "wm", "size"], 5_000);
				// Prefer "Override size: WxH" if present, else "Physical size: WxH".
				const text = res.stdout.toString("utf8");
				const matches = [...text.matchAll(/(\d+)x(\d+)/g)];
				const last = matches.at(-1);
				if (last) {
					base = { width: Number(last[1]), height: Number(last[2]) };
					this.displaySize.set(serial, base);
				}
			}
			if (!base) {
				const shot = await this.screenshot(serial);
				base = { width: shot.width || 1080, height: shot.height || 2400 };
			}
		}
		const wantLandscape = this.lastFrameLandscape.get(serial);
		if (wantLandscape !== undefined && (base.width > base.height) !== wantLandscape) {
			return { width: base.height, height: base.width };
		}
		return base;
	}

	private async grpcTouch(serial: string, ep: GrpcEndpoint, x: number, y: number, pressure: number): Promise<void> {
		const msg = pbBytes(1, Buffer.concat([pbVarint(1, x), pbVarint(2, y), pbVarint(3, 0), pbVarint(4, pressure)]));
		await this.grpcUnary(serial, ep, "sendTouch", msg, 3_000);
	}

	private async grpcKey(serial: string, ep: GrpcEndpoint, opts: { key?: string; text?: string }): Promise<void> {
		// KeyboardEvent { eventType=2 (keypress=2), key=4, text=5 }
		const parts: Buffer[] = [pbVarint(2, 2)];
		if (opts.text !== undefined) parts.push(pbString(5, opts.text));
		else if (opts.key !== undefined) parts.push(pbString(4, opts.key));
		await this.grpcUnary(serial, ep, "sendKey", Buffer.concat(parts), 3_000);
	}

	async pointer(serial: string, phase: "down" | "move" | "up", xRatio: number, yRatio: number): Promise<void> {
		const dims = await this.deviceDims(serial);
		const x = Math.round(Math.min(Math.max(xRatio, 0), 1) * dims.width);
		const y = Math.round(Math.min(Math.max(yRatio, 0), 1) * dims.height);
		const ep = this.grpcFor(serial);
		if (ep) {
			try {
				await this.grpcTouch(serial, ep, x, y, phase === "up" ? 0 : 1);
				return;
			} catch {
				this.dropSession(serial);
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
				await this.grpcTouch(serial, ep, x, y, 1);
				await delay(Math.max(20, Math.min(holdMs, 10_000)));
				await this.grpcTouch(serial, ep, x, y, 0);
				return;
			} catch {
				this.dropSession(serial);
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

		const ep = this.grpcFor(serial);
		if (ep) {
			try {
				const steps = Math.max(4, Math.min(20, Math.round(ms / 18)));
				const stepMs = Math.max(8, Math.round(ms / steps));
				for (let i = 0; i <= steps; i++) {
					const t = i / steps;
					const x = Math.round(x1 + (x2 - x1) * t);
					const y = Math.round(y1 + (y2 - y1) * t);
					await this.grpcTouch(serial, ep, x, y, 1);
					if (i < steps) await delay(stepMs);
				}
				await this.grpcTouch(serial, ep, x2, y2, 0);
				return;
			} catch {
				this.dropSession(serial);
			}
		}

		const tc = this.toolchain();
		if (!tc.adb) throw new Error("adb not found.");
		const res = await exec(tc.adb, ["-s", serial, "shell", "input", "swipe", String(x1), String(y1), String(x2), String(y2), String(ms)], 15_000);
		if (res.code !== 0) throw new Error(res.stderr.trim() || "adb swipe failed");
	}

	async typeText(serial: string, text: string, submit = false): Promise<void> {
		const tc = this.toolchain();
		if (tc.adb) {
			// Prefer `adb shell input text` over gRPC `sendKey`: AVDs with `hw.keyboard=no` silently drop gRPC keyboard events.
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
			return;
		}
		const ep = this.grpcFor(serial);
		if (ep && /^[\x20-\x7e\r\n]*$/.test(text) && text.length <= 512) {
			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				if (lines[i].length > 0) await this.grpcKey(serial, ep, { text: lines[i] });
				if (i < lines.length - 1 || submit) await this.grpcKey(serial, ep, { key: "Enter" });
			}
			return;
		}
		throw new Error("adb not found.");
	}

	async key(serial: string, key: string): Promise<void> {
		if (key.length === 1) {
			await this.typeText(serial, key, false);
			return;
		}
		const tc = this.toolchain();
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
		if (tc.adb && code !== undefined) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "input", "keyevent", String(code)], 5_000);
			if (res.code !== 0) throw new Error(res.stderr.trim() || `adb keyevent ${code} failed`);
			return;
		}
		const ep = this.grpcFor(serial);
		const grpcKeyName = GRPC_SPECIAL_KEYS[key.toLowerCase()];
		if (ep && grpcKeyName) {
			await this.grpcKey(serial, ep, { key: grpcKeyName });
			return;
		}
		if (!tc.adb) throw new Error("adb not found.");
		throw new Error(`Unsupported Android key: ${key}`);
	}

	async button(serial: string, button: string, currentOrientation: SimulatorOrientation): Promise<SimulatorOrientation> {
		if (button === "rotate_left" || button === "rotate_right") {
			const order: SimulatorOrientation[] = ["portrait", "landscape-right", "portrait-upside-down", "landscape-left"];
			const idx = Math.max(0, order.indexOf(currentOrientation));
			const nextIdx = (idx + (button === "rotate_right" ? 1 : 3)) % 4;
			const next = order[nextIdx];
			const ep = this.grpcFor(serial);
			if (ep) {
				try {
					// PhysicalModelValue { target=1 (ROTATION=1), value=3 (ParameterValue { data=1 packed float [0,0,deg] }) }
					const zDeg = nextIdx * 90;
					const pv = pbPackedFloats(1, [0, 0, zDeg]);
					const req = Buffer.concat([pbVarint(1, 1), pbBytes(3, pv)]);
					await this.grpcUnary(serial, ep, "setPhysicalModel", req, 4_000);
				} catch {
					this.dropSession(serial);
				}
			}
			const tc = this.toolchain();
			if (tc.adb) {
				await exec(tc.adb, ["-s", serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0"], 5_000);
				await exec(tc.adb, ["-s", serial, "shell", "settings", "put", "system", "user_rotation", String(nextIdx)], 5_000);
			}
			this.displaySize.delete(serial);
			return next;
		}

		// Prefer `adb shell input keyevent` over gRPC `sendKey`: modern AVDs with `hw.mainKeys=no`
		// or `hw.keyboard=no` silently accept and drop hardware `GoHome`/`GoBack`/`AppSwitch` events.
		const tc = this.toolchain();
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
		if (tc.adb) {
			const res = await exec(tc.adb, ["-s", serial, "shell", "input", "keyevent", String(code)], 5_000);
			if (res.code !== 0) throw new Error(res.stderr.trim() || `adb button ${button} failed`);
			return currentOrientation;
		}
		const ep = this.grpcFor(serial);
		const grpcBtnKey = GRPC_BUTTON_KEYS[button];
		if (ep && grpcBtnKey) {
			await this.grpcKey(serial, ep, { key: grpcBtnKey });
			return currentOrientation;
		}
		throw new Error("adb not found.");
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
