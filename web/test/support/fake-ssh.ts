// A stand-in for the SSH core (src/ssh.ts) and the machine at its other end: `connect` checks the
// host key fingerprint and the browser's key as sshd would, an exec channel prints what
// `pine service` prints, and a direct-tcpip channel reaches a stand-in daemon, a real HTTP server
// on a loopback port of this computer.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import net, { type AddressInfo } from "node:net";
import type { NativeInfo } from "../../../src/access/native-codec.ts";
import type { NativeAccessClient, NativeConnectOptions, NativePairOptions } from "../../src/native-access.ts";
import { pairedFingerprint, type PairAnswer } from "../../src/pairing.ts";
import type { NativeTransport, OpenNativeStream } from "../../src/peer.ts";
import { PeerClosed, RelayClosed, SshRefused, type Channel, type Connection, type ConnectOptions, type OpenStream, type Transport } from "../../src/ssh.ts";

export type Daemon = { port: number; token: string; seen: { method: string; url: string; auth?: string; host?: string; body: string }[]; stop(): Promise<void> };

/** A daemon of the test's own: the token it takes, what it was asked, and a few answers. */
export async function startDaemon(token = "t0ken-of-the-daemon"): Promise<Daemon> {
	const seen: Daemon["seen"] = [];
	const streams = new Set<ServerResponse>();
	const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, host: req.headers.host, body });
			if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
			if (req.url === "/agents") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ id: "main", main: true }]));
			if (req.url === "/agents/main/message") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ echoed: JSON.parse(body) }));
			if (req.url === "/agents/main/image") return void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
			// Media the page may ask for, and some it may not be shown (media.test.ts).
			if (req.url === "/media/tool/t1") return void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
			if (req.url === "/agents/main/image?path=clip.mp4&session=s1") return void res.writeHead(200, { "content-type": "video/mp4" }).end(Buffer.from("not really a video"));
			if (req.url === "/media/tool/page") return void res.writeHead(200, { "content-type": "text/html" }).end("<script>alert(1)</script>");
			if (req.url === "/media/tool/drawing") return void res.writeHead(200, { "content-type": "image/svg+xml" }).end("<svg/>");
			if (req.url === "/agents/main/view/download" && req.method === "POST") {
				const parsed = JSON.parse(body || "{}");
				if (parsed.legacy) return void res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
				if (parsed.tooBig) return void res.writeHead(413, { "content-type": "application/json" }).end('{"error":"selection too large"}');
				if (Array.isArray(parsed.paths) && parsed.paths.length > 1) {
					return void res.writeHead(200, { "content-type": "application/zip", "content-disposition": 'attachment; filename="bundle.zip"' }).end(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
				}
				return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="data.bin"' }).end(Buffer.from([0, 1, 2, 3]));
			}
			if (req.url?.startsWith("/events/stream")) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`data: ${JSON.stringify({ topic: "pine/hello", payload: { n: 1 } })}\n\n`);
				streams.add(res);
				res.on("close", () => streams.delete(res));
				return;
			}
			res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		port: (server.address() as AddressInfo).port,
		token,
		seen,
		async stop() {
			for (const res of streams) res.destroy();
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}

/** A channel on a Node socket. */
function socketChannel(socket: net.Socket): Channel {
	const closed = new Promise<{ exitStatus?: number }>((resolve) => socket.once("close", () => resolve({})));
	return {
		onData: (fn) => void socket.on("data", (d: Buffer) => fn(new Uint8Array(d))),
		onStderr: () => {},
		send: async (bytes) => void socket.write(typeof bytes === "string" ? bytes : Buffer.from(bytes)),
		close: async () => void socket.end(),
		closed,
	};
}

/** An exec channel that prints `out` and `err` and, with `exit`, ends with that status; without it, it stays open (cat). */
function execChannel(out: string, err: string, exit?: number): Channel & { ended: boolean } {
	let ended = false;
	let finish!: (v: { exitStatus?: number }) => void;
	const closed = new Promise<{ exitStatus?: number }>((resolve) => (finish = resolve));
	const channel = {
		get ended() {
			return ended;
		},
		onData: (fn: (b: Uint8Array) => void) => void setTimeout(() => out && fn(new TextEncoder().encode(out)), 1),
		onStderr: (fn: (b: Uint8Array) => void) => void setTimeout(() => err && fn(new TextEncoder().encode(err)), 1),
		send: async () => {},
		close: async () => {
			ended = true;
			finish({});
		},
		closed,
	};
	if (exit !== undefined) setTimeout(() => ((ended = true), finish({ exitStatus: exit })), 5);
	return channel;
}

export type Machine = {
	/** The host key's fingerprint the machine shows now. */
	fingerprint: string;
	/** Whether the browser's key is in authorized_keys. */
	authorized: boolean;
	/** What `pine service` prints there, its standard error and how it exits (none: it stays, as `cat` holds it). */
	service: { out: string; err?: string; exit?: number };
	/** Each connection: the relay address, the user and the fingerprint it was told to accept. */
	connects: { url: string; user: string; hostFingerprint: string }[];
	/** Each command run and each forward asked for. */
	commands: string[];
	forwards: { host: string; port: number }[];
	/** Connections open now. */
	open: number;
	/** Whether the relay reaches the machine; false: the relay closes with "unreachable" (4504), "refused": the relay refuses before the WebSocket opens, "tls": no TLS from a Funnel name (4525). */
	reachable: boolean | "refused" | "tls";
	/** Cuts every open connection, as a relay that restarts or a network that drops does. */
	drop(): void;
	connect(options: ConnectOptions): Promise<Connection>;
	/** As a paired computer: the pairing open at the computer (its code, taken by the first session that names it), and none after. */
	pairCode?: string;
	/** As a paired computer: how many times a session got past the host key and offered the browser's key. */
	keysOffered: number;
	/** As a paired computer: the names that pairing requests carried. */
	pairings: string[];
	/** As a paired computer: the owner's answer at the computer to the pairing request waiting, with the computer's name on a yes. */
	answer(decision: "allow" | "refuse" | "expired", computerName?: string): void;
	/** As a paired computer: what the meeting service makes of a browser that asks for it. */
	meeting: "ok" | PeerClosed["reason"];
	/** As a paired computer: the stand-in for the native peer transport's opener (web/src/peer.ts). */
	peerNative(id: string): OpenNativeStream;
	/** As a paired computer: the stand-in for `connectNativeAccess`. */
	connectNative(options: NativeConnectOptions): Promise<NativeAccessClient>;
	/** As a paired computer: the stand-in for `pairNativeAccess`. */
	pairNative(options: NativePairOptions): Promise<PairAnswer>;
};

/** The four digits the stand-in computer shows. */
export const DIGITS = "4821";

export const fp = (c: string) => `SHA256:${c.repeat(43)}`;

/** A transport that carries nothing: the stand-in connection never reads it, and only says where it went. */
export type FakeTransport = Transport & { where: string };
export type FakeNativeTransport = NativeTransport & { where: string };

/** An opener of a transport that says it goes to `where` (the relay's address the bridge asked for). */
export function fakeStream(where: string): OpenStream {
	return async (): Promise<FakeTransport> => ({ where, write: async () => {}, onData: () => {}, ended: new Promise(() => {}), close: () => {} });
}

export function fakeNativeStream(where: string): OpenNativeStream {
	return async (): Promise<FakeNativeTransport> => {
		const control: Transport = { write: async () => {}, onData: () => {}, ended: new Promise(() => {}), close: () => {} };
		const bulk = { send: async () => {}, onMessage: () => {}, close: () => {} };
		return { where, control, bulk, close: () => {} };
	};
}

/** A machine whose pine runs the daemon given, at its port on the loopback. */
export function fakeMachine(daemon: Daemon): Machine {
	const cuts = new Set<() => void>();
	const m: Machine = {
		fingerprint: fp("h"),
		authorized: true,
		service: { out: `${JSON.stringify({ base: `http://127.0.0.1:${daemon.port}`, token: daemon.token, started: true, home: "~/.pine", version: "0.50.0", mode: "attached" })}\n` },
		connects: [],
		commands: [],
		forwards: [],
		open: 0,
		reachable: true,
		drop() {
			for (const cut of [...cuts]) cut();
		},
		keysOffered: 0,
		pairings: [],
		answer: () => {
			throw new Error("no pairing request is waiting");
		},
		meeting: "ok",
		peerNative: (id) => async () => {
			if (m.meeting !== "ok") throw new PeerClosed(m.meeting);
			return fakeNativeStream(`peer:${id}`)();
		},
		async pairNative(options) {
			const transport = (await options.open()) as FakeNativeTransport;
			const expectedFp = options.hostFingerprint ?? pairedFingerprint(options.machineId);
			m.connects.push({ url: transport.where, user: `pair.${options.secret}`, hostFingerprint: expectedFp });
			if (expectedFp !== m.fingerprint) throw new SshRefused("host-key", "not the confirmed key", m.fingerprint);
			m.keysOffered++;
			const open = m.pairCode;
			m.pairCode = undefined;
			if (!open || options.secret !== open) return { ok: false, reason: "expired" };
			m.pairings.push(options.name);
			return new Promise<PairAnswer>((resolve) => {
				let done = false;
				const finish = (ans: PairAnswer) => {
					if (done) return;
					done = true;
					options.signal?.removeEventListener("abort", onAbort);
					resolve(ans);
				};
				const onAbort = () => finish({ ok: false, reason: "expired" });
				if (options.signal?.aborted) return finish({ ok: false, reason: "expired" });
				options.signal?.addEventListener("abort", onAbort, { once: true });
				setTimeout(() => {
					if (!done) options.onCode?.(DIGITS);
				}, 1);
				m.answer = (decision, computerName = "Studio Mac") => {
					if (decision === "allow") {
						m.authorized = true;
						finish({ ok: true, name: computerName });
					} else {
						finish({ ok: false, reason: decision === "refuse" ? "refused" : "expired" });
					}
				};
			});
		},
		async connectNative(options) {
			const transport = (await options.open()) as FakeNativeTransport;
			const expectedFp = options.hostFingerprint ?? pairedFingerprint(options.machineId);
			m.connects.push({ url: transport.where, user: "pine", hostFingerprint: expectedFp });
			if (expectedFp !== m.fingerprint) throw new SshRefused("host-key", "not the confirmed key", m.fingerprint);
			m.keysOffered++;
			if (!m.authorized) throw new SshRefused("not-authorized", "key refused");
			m.open++;
			let gone = false;
			let ended!: () => void;
			const closed = new Promise<void>((resolve) => (ended = resolve));
			const eventAborts = new Set<AbortController>();
			const cut = () => {
				if (!gone) m.open--;
				gone = true;
				cuts.delete(cut);
				for (const ac of eventAborts) ac.abort();
				eventAborts.clear();
				ended();
			};
			cuts.add(cut);
			let parsedInfo: NativeInfo = {};
			try {
				const raw = JSON.parse(m.service.out.trim());
				parsedInfo = { mode: raw.mode, home: raw.home, version: raw.version, started: raw.started };
			} catch {}
			return {
				info: parsedInfo,
				async probe() {
					return !gone;
				},
				setPaused() {},
				async call(method, url, body) {
					if (gone) return { ok: false, status: 0, data: { error: "closed" } };
					const res = await fetch(`http://127.0.0.1:${daemon.port}${url}`, {
						method,
						headers: {
							authorization: `Bearer ${daemon.token}`,
							...(body !== undefined ? { "content-type": "application/json" } : {}),
						},
						body: body !== undefined ? JSON.stringify(body) : undefined,
					});
					const text = await res.text();
					let data: any = text;
					try {
						data = JSON.parse(text);
					} catch {}
					return { ok: res.ok, status: res.status, data };
				},
				async media(target) {
					if (gone) throw new Error("closed");
					const res = await fetch(`http://127.0.0.1:${daemon.port}${target}`, {
						headers: { authorization: `Bearer ${daemon.token}` },
					});
					const bytes = new Uint8Array(await res.arrayBuffer());
					return { type: res.headers.get("content-type") ?? "application/octet-stream", bytes };
				},
				async download(target, body) {
					if (gone) throw new Error("closed");
					const res = await fetch(`http://127.0.0.1:${daemon.port}${target}`, {
						method: "POST",
						headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
						body: JSON.stringify(body),
					});
					const bytes = new Uint8Array(await res.arrayBuffer());
					return { type: res.headers.get("content-type") ?? "application/octet-stream", bytes, disposition: res.headers.get("content-disposition") ?? undefined };
				},
				events(signal, on) {
					const ac = new AbortController();
					eventAborts.add(ac);
					const onStop = () => ac.abort();
					signal.addEventListener("abort", onStop, { once: true });
					void (async () => {
						try {
							const res = await fetch(`http://127.0.0.1:${daemon.port}/events/stream`, {
								headers: { authorization: `Bearer ${daemon.token}` },
								signal: ac.signal,
							});
							if (!res.ok || !res.body) {
								on.connection(false);
								return;
							}
							on.connection(true);
							const reader = res.body.getReader();
							const dec = new TextDecoder();
							let buf = "";
							while (!ac.signal.aborted && !gone) {
								const { done, value } = await reader.read();
								if (done) break;
								buf += dec.decode(value, { stream: true });
								let nl: number;
								while ((nl = buf.indexOf("\n")) !== -1) {
									const line = buf.slice(0, nl).trim();
									buf = buf.slice(nl + 1);
									if (line.startsWith("data:")) {
										try {
											on.batch([JSON.parse(line.slice(5).trim())]);
										} catch {}
									}
								}
							}
						} catch {
							// aborted or closed
						} finally {
							eventAborts.delete(ac);
							signal.removeEventListener("abort", onStop);
							on.connection(false);
						}
					})();
				},
				close: cut,
				closed,
			};
		},
		async connect(options) {
			const transport = (await options.open()) as FakeTransport;
			m.connects.push({ url: transport.where, user: options.user, hostFingerprint: options.hostFingerprint });
			if (m.reachable === "refused") throw new RelayClosed(0, "");
			if (m.reachable === "tls") throw new RelayClosed(4525, "No TLS from the server: Tailscale Funnel may be off for this port.");
			if (!m.reachable) throw new RelayClosed(4504, "The server could not be reached.");
			if (options.hostFingerprint !== m.fingerprint) throw new SshRefused("host-key", "not the confirmed key", m.fingerprint);
			m.keysOffered++;
			if (!m.authorized) throw new SshRefused("not-authorized", "key refused");
			m.open++;
			let gone = false;
			let ended!: () => void;
			const closed = new Promise<void>((resolve) => (ended = resolve));
			const sockets = new Set<net.Socket>();
			const execs = new Set<Channel>();
			const cut = () => {
				if (!gone) m.open--;
				gone = true;
				cuts.delete(cut);
				for (const s of sockets) s.destroy();
				for (const e of execs) void e.close();
				ended();
			};
			cuts.add(cut);
			return {
				async exec(command) {
					if (gone) throw new Error("the connection is closed");
					m.commands.push(command);
					const channel = execChannel(m.service.out, m.service.err ?? "", m.service.exit);
					execs.add(channel);
					return channel;
				},
				async forward(host, port) {
					if (gone) throw new Error("the connection is closed");
					m.forwards.push({ host, port });
					const socket = net.connect(daemon.port, "127.0.0.1");
					sockets.add(socket);
					await new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject));
					return socketChannel(socket);
				},
				async close() {
					cut();
				},
				closed,
			};
		},
	};
	return m;
}
