// Best-effort host LAN → Android Emulator mDNS relay (RFC 6762 / 6763).
//
// Why this exists: the Android Emulator runs inside a QEMU VM behind user-mode NAT (10.0.2.x),
// which routes outbound unicast TCP/UDP to host LAN IPs normally but drops link-local multicast
// (224.0.0.251:5353). As a result, Android's NsdManager never hears LAN Bonjour/Avahi services
// (such as Pine's `_pine._tcp` or local dev servers), unlike the macOS iOS Simulator which shares
// the host network stack.
//
// How it works without root, vmnet, or app changes (macOS, Linux, Windows):
//   1. Binds a shared UDP4 multicast socket on 224.0.0.251:5353 (`reuseAddr: true`).
//   2. Enumerates active LAN service types via standard DNS-SD (`_services._dns-sd._udp.local`),
//      queries each discovered type, and listens for ongoing announcements / goodbyes / TXT updates.
//   3. Pipes raw mDNS response datagrams into the emulator's own 224.0.0.251:5353 via a single
//      persistent unprivileged `adb -s <serial> exec-in nc -4 -u -n 224.0.0.251 5353` process
//      with 25 ms pacing so each write flushes as its own intact UDP datagram.
//   4. Replays live cached responses every 4 s while the emulator is active because Android's
//      MdnsDiscoveryManager only caches records for service types an app is currently browsing.
import { type ChildProcess, spawn } from "node:child_process";
import dgram from "node:dgram";
import os from "node:os";

const MDNS_ADDR = "224.0.0.251";
const MDNS_PORT = 5353;
const DNS_SD_META = "_services._dns-sd._udp.local";
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;

const MAX_PACKET_BYTES = 4096;
const MAX_CACHE_ENTRIES = 64;
const MAX_SERVICE_TYPES = 32;
const MAX_SEND_QUEUE = 64;
const PACING_MS = 25;
const REPLAY_MS = 4_000;
const BROWSE_MS = 30_000;
const QUERY_COOLDOWN_MS = 15_000;
const DEDUPE_MS = 1_500;
const MAX_INJECTOR_FAILURES = 4;

export interface MdnsAnswer {
	name: string;
	type: number;
	ttl: number;
	ptr?: string;
}

export interface ParsedMdnsResponse {
	answers: MdnsAnswer[];
	hasSrvOrTxt: boolean;
}

/** Build a standard mDNS query packet (ID=0, QDCOUNT=1, QCLASS=IN) for `name` and `qtype`. */
export function encodeDnsQuery(name: string, qtype: number): Buffer {
	const labels = name.replace(/\.+$/, "").split(".").filter(Boolean);
	const parts: Buffer[] = [Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])];
	for (const label of labels) {
		const b = Buffer.from(label, "utf8");
		if (b.length === 0 || b.length > 63) continue;
		parts.push(Buffer.from([b.length]), b);
	}
	parts.push(Buffer.from([0x00, (qtype >>> 8) & 0xff, qtype & 0xff, 0x00, 0x01]));
	return Buffer.concat(parts);
}

/** Decode a DNS domain name starting at `offset`, safely following RFC 1035 compression pointers. */
function readDnsName(buf: Buffer, offset: number): { name: string; next: number } | undefined {
	const labels: string[] = [];
	let pos = offset;
	let nextAfterFirstJump = -1;
	let jumps = 0;

	while (pos < buf.length) {
		const len = buf[pos];
		if (len === 0) {
			return {
				name: labels.join("."),
				next: nextAfterFirstJump >= 0 ? nextAfterFirstJump : pos + 1,
			};
		}
		if ((len & 0xc0) === 0xc0) {
			if (pos + 1 >= buf.length) return undefined;
			const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
			if (ptr >= buf.length || ++jumps > 16) return undefined;
			if (nextAfterFirstJump < 0) nextAfterFirstJump = pos + 2;
			pos = ptr;
			continue;
		}
		if ((len & 0xc0) !== 0) return undefined;
		pos += 1;
		if (pos + len > buf.length) return undefined;
		labels.push(buf.subarray(pos, pos + len).toString("utf8"));
		pos += len;
	}
	return undefined;
}

/**
 * Parse an mDNS response packet (`QR=1`, `RCODE=0`) into its Answer records and whether the packet
 * already carries SRV/TXT resolution records in Answer or Additional sections.
 */
export function parseMdnsResponse(buf: Buffer): ParsedMdnsResponse | undefined {
	if (buf.length < 12 || buf.length > MAX_PACKET_BYTES) return undefined;
	const flags = buf.readUInt16BE(2);
	if ((flags & 0x8000) === 0) return undefined; // Query, not a response
	if ((flags & 0x000f) !== 0) return undefined; // Non-zero RCODE

	const qdcount = buf.readUInt16BE(4);
	const ancount = buf.readUInt16BE(6);
	const nscount = buf.readUInt16BE(8);
	const arcount = buf.readUInt16BE(10);
	if (ancount === 0) return undefined;

	let pos = 12;
	for (let i = 0; i < qdcount; i++) {
		const q = readDnsName(buf, pos);
		if (!q || q.next + 4 > buf.length) return undefined;
		pos = q.next + 4;
	}

	const answers: MdnsAnswer[] = [];
	let hasSrvOrTxt = false;
	const totalRecords = ancount + nscount + arcount;
	for (let i = 0; i < totalRecords; i++) {
		const rn = readDnsName(buf, pos);
		if (!rn || rn.next + 10 > buf.length) break;
		const type = buf.readUInt16BE(rn.next);
		const ttl = buf.readUInt32BE(rn.next + 4);
		const rdlength = buf.readUInt16BE(rn.next + 8);
		const rdataStart = rn.next + 10;
		const rdataEnd = rdataStart + rdlength;
		if (rdataEnd > buf.length) break;

		if (type === TYPE_SRV || type === TYPE_TXT) hasSrvOrTxt = true;
		if (i < ancount) {
			let ptr: string | undefined;
			if (type === TYPE_PTR) {
				ptr = readDnsName(buf, rdataStart)?.name;
			}
			answers.push({ name: rn.name, type, ttl, ...(ptr ? { ptr } : {}) });
		}
		pos = rdataEnd;
	}

	return answers.length > 0 ? { answers, hasSrvOrTxt } : undefined;
}

/** Private LAN IPv4 addresses on this host (skips loopback and VPNs like Tailscale 100.64/10). */
function lanIpv4Addresses(): string[] {
	const out: string[] = [];
	const ifaces = os.networkInterfaces();
	for (const entries of Object.values(ifaces)) {
		if (!entries) continue;
		for (const info of entries) {
			if (info.family !== "IPv4" || info.internal) continue;
			const ip = info.address;
			if (ip.startsWith("192.168.") || ip.startsWith("10.") || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) {
				out.push(ip);
			}
		}
	}
	return out;
}

interface CachedPacket {
	bytes: Buffer;
	expiresAt: number;
	recordKeys: Set<string>;
}

/**
 * Best-effort LAN → Android Emulator mDNS relay for a single emulator serial.
 * All errors degrade silently so host firewalls or unusual AVDs never disrupt the simulator.
 */
export class AndroidMdnsRelay {
	private readonly adb: string;
	private readonly serial: string;
	private closed = false;
	private socket?: dgram.Socket;
	private injector?: ChildProcess;
	private injectorFailures = 0;

	private readonly cache = new Map<string, CachedPacket>();
	private readonly serviceTypes = new Set<string>();
	private readonly lastQueried = new Map<string, number>();
	private readonly recentlySent = new Map<string, number>();
	private readonly sendQueue: Buffer[] = [];
	private drainTimer?: ReturnType<typeof setTimeout>;
	private retryBrowseTimer?: ReturnType<typeof setTimeout>;
	private browseTimer?: ReturnType<typeof setInterval>;
	private replayTimer?: ReturnType<typeof setInterval>;

	constructor(adb: string, serial: string) {
		this.adb = adb;
		this.serial = serial;
	}

	start(): void {
		if (this.closed || this.socket || !this.serial.startsWith("emulator-")) return;
		try {
			const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
			this.socket = sock;
			sock.on("error", () => {
				// Best-effort: port 5353 blocked by OS/firewall or network change.
				this.stop();
			});
			sock.on("message", (msg, rinfo) => this.onPacket(msg, rinfo.address));
			sock.bind(MDNS_PORT, () => {
				if (this.closed) return;
				let joined = false;
				for (const ip of lanIpv4Addresses()) {
					try {
						sock.addMembership(MDNS_ADDR, ip);
						joined = true;
					} catch {
						// Ignore interfaces that do not support multicast.
					}
				}
				if (!joined) {
					try {
						sock.addMembership(MDNS_ADDR);
					} catch {
						this.stop();
						return;
					}
				}
				this.browseLan();
				// One quick retry catches freshly booted emulators whose Wi-Fi stack comes up seconds after boot_completed.
				this.retryBrowseTimer = setTimeout(() => this.browseLan(), 2_500);
				this.retryBrowseTimer.unref();
				this.browseTimer = setInterval(() => this.browseLan(), BROWSE_MS);
				this.browseTimer.unref();
				this.replayTimer = setInterval(() => this.replayCached(), REPLAY_MS);
				this.replayTimer.unref();
			});
		} catch {
			this.stop();
		}
	}

	stop(): void {
		if (this.closed) return;
		this.closed = true;
		if (this.drainTimer) clearTimeout(this.drainTimer);
		if (this.retryBrowseTimer) clearTimeout(this.retryBrowseTimer);
		if (this.browseTimer) clearInterval(this.browseTimer);
		if (this.replayTimer) clearInterval(this.replayTimer);
		this.drainTimer = undefined;
		this.retryBrowseTimer = undefined;
		this.browseTimer = undefined;
		this.replayTimer = undefined;
		this.sendQueue.length = 0;
		this.cache.clear();
		this.serviceTypes.clear();
		this.lastQueried.clear();
		this.recentlySent.clear();
		if (this.socket) {
			try {
				this.socket.close();
			} catch {
				// ignore
			}
			this.socket = undefined;
		}
		this.closeInjector();
	}

	private closeInjector(): void {
		const proc = this.injector;
		this.injector = undefined;
		if (!proc) return;
		try {
			proc.stdin?.end();
		} catch {
			// ignore
		}
		try {
			proc.kill();
		} catch {
			// ignore
		}
	}

	private ensureInjector(): ChildProcess | undefined {
		if (this.closed || this.injectorFailures >= MAX_INJECTOR_FAILURES) return undefined;
		if (this.injector && this.injector.exitCode === null && !this.injector.killed && this.injector.stdin && !this.injector.stdin.destroyed) {
			return this.injector;
		}
		try {
			// `adb exec-in` is 8-bit binary clean (no PTY CR/LF translation), and AOSP toybox `nc`
			// runs as unprivileged `shell` on both Google APIs and Google Play emulator images.
			const child = spawn(this.adb, ["-s", this.serial, "exec-in", "nc", "-4", "-u", "-n", MDNS_ADDR, String(MDNS_PORT)], {
				stdio: ["pipe", "ignore", "ignore"],
			});
			this.injector = child;
			child.stdin?.on("error", () => {
				if (this.injector === child) this.closeInjector();
			});
			child.on("error", () => {
				this.injectorFailures++;
				if (this.injector === child) this.injector = undefined;
			});
			child.on("exit", (code) => {
				if (!this.closed && code !== 0) this.injectorFailures++;
				if (this.injector === child) this.injector = undefined;
			});
			return child;
		} catch {
			this.injectorFailures++;
			return undefined;
		}
	}

	private sendLanQuery(name: string, qtype: number): void {
		const sock = this.socket;
		if (!sock || this.closed) return;
		const key = `${name.toLowerCase()}:${qtype}`;
		const now = Date.now();
		if (now - (this.lastQueried.get(key) ?? 0) < QUERY_COOLDOWN_MS) return;
		this.lastQueried.set(key, now);
		if (this.lastQueried.size > 128) {
			for (const [k, t] of this.lastQueried) {
				if (now - t > QUERY_COOLDOWN_MS) this.lastQueried.delete(k);
			}
		}

		const pkt = encodeDnsQuery(name, qtype);
		const addrs = lanIpv4Addresses();
		if (addrs.length === 0) {
			sock.send(pkt, MDNS_PORT, MDNS_ADDR, () => {});
			return;
		}
		for (const ip of addrs) {
			try {
				sock.setMulticastInterface(ip);
				sock.send(pkt, MDNS_PORT, MDNS_ADDR, () => {});
			} catch {
				// ignore per-interface send errors
			}
		}
	}

	private browseLan(): void {
		if (this.closed || !this.socket) return;
		this.sendLanQuery(DNS_SD_META, TYPE_PTR);
		for (const st of this.serviceTypes) {
			this.sendLanQuery(st, TYPE_PTR);
		}
	}

	private onPacket(msg: Buffer, fromAddr: string): void {
		if (this.closed) return;
		const parsed = parseMdnsResponse(msg);
		if (!parsed) return;

		const now = Date.now();
		let onlyMeta = true;
		let positiveTtl = Number.POSITIVE_INFINITY;
		const recordKeys = new Set<string>();

		for (const ans of parsed.answers) {
			const lowerName = ans.name.toLowerCase();
			if (lowerName === DNS_SD_META && ans.type === TYPE_PTR && ans.ptr) {
				const st = ans.ptr.toLowerCase();
				if (st.endsWith(".local") && this.serviceTypes.size < MAX_SERVICE_TYPES) {
					this.serviceTypes.add(st);
					this.sendLanQuery(st, TYPE_PTR);
				}
				continue;
			}
			onlyMeta = false;
			recordKeys.add(`${lowerName}:${ans.type}`);
			if (ans.ttl > 0 && ans.ttl < positiveTtl) positiveTtl = ans.ttl;

			// If a responder returned only PTR without SRV/TXT in Additional, ask for SRV+TXT so
			// Android's NsdManager can resolve the service without sending queries out of QEMU.
			if (ans.type === TYPE_PTR && ans.ptr && ans.ttl > 0 && !parsed.hasSrvOrTxt) {
				this.sendLanQuery(ans.ptr, TYPE_SRV);
				this.sendLanQuery(ans.ptr, TYPE_TXT);
			}
		}

		if (onlyMeta || recordKeys.size === 0) return;

		// Goodbye packet (all answer TTLs are 0): forward immediately and evict matching cache entries
		// so rotated records (such as Pine's pairing nonce) are never replayed stale.
		if (!Number.isFinite(positiveTtl)) {
			for (const [k, entry] of this.cache) {
				if (!k.startsWith(`${fromAddr}|`)) continue;
				for (const rk of recordKeys) {
					if (entry.recordKeys.has(rk)) {
						this.cache.delete(k);
						break;
					}
				}
			}
			this.enqueue(Buffer.from(msg), false);
			return;
		}

		const cacheKey = `${fromAddr}|${[...recordKeys].sort().join(",")}`;
		const ttlSec = Math.max(15, Math.min(positiveTtl, 300));
		const copy = Buffer.from(msg);
		this.cache.set(cacheKey, { bytes: copy, expiresAt: now + ttlSec * 1000, recordKeys });
		if (this.cache.size > MAX_CACHE_ENTRIES) {
			const oldest = this.cache.keys().next().value;
			if (oldest !== undefined) this.cache.delete(oldest);
		}
		this.enqueue(copy, true);
	}

	private replayCached(): void {
		if (this.closed || this.cache.size === 0) return;
		const now = Date.now();
		for (const [key, entry] of this.cache) {
			if (entry.expiresAt <= now) {
				this.cache.delete(key);
				continue;
			}
			this.enqueue(entry.bytes, false);
		}
	}

	private enqueue(pkt: Buffer, dedupe: boolean): void {
		if (this.closed) return;
		if (dedupe) {
			const now = Date.now();
			const fp = pkt.toString("base64");
			const prev = this.recentlySent.get(fp);
			if (prev !== undefined && now - prev < DEDUPE_MS) return;
			this.recentlySent.set(fp, now);
			if (this.recentlySent.size > 128) {
				for (const [k, t] of this.recentlySent) {
					if (now - t > DEDUPE_MS) this.recentlySent.delete(k);
				}
			}
		}
		if (this.sendQueue.length >= MAX_SEND_QUEUE) this.sendQueue.shift();
		this.sendQueue.push(pkt);
		if (!this.drainTimer) this.drain();
	}

	private drain(): void {
		this.drainTimer = undefined;
		if (this.closed || this.sendQueue.length === 0) return;
		const pkt = this.sendQueue.shift()!;
		const proc = this.ensureInjector();
		if (proc?.stdin && !proc.stdin.destroyed) {
			try {
				proc.stdin.write(pkt);
			} catch {
				this.closeInjector();
			}
		}
		if (this.sendQueue.length > 0 && !this.closed) {
			this.drainTimer = setTimeout(() => this.drain(), PACING_MS);
			this.drainTimer.unref();
		}
	}
}
