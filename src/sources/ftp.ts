import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Type } from "typebox";
import { PICTURES, receivedDir } from "../mime.ts";
import { timingSafeEqual } from "../security.ts";
import type { SourceType } from "../source-types.ts";
import type { SourceApi } from "../sources.ts";
import { errText } from "../util.ts";
import { capped } from "../watching.ts";

/**
 * An FTP drop: a small FTP server that accepts uploads and nothing else. For cameras, doorbells,
 * scanners and other devices whose only way of sending a file is "upload to FTP server".
 *
 * options: { port, user, password, host?, allow?, pasvPorts?, maxFileMb?, keepDays? }
 *   port, user, password  what you enter in the device. The password must have 8 characters or more.
 *   host       address to listen on. Default "0.0.0.0": devices on your network have to reach it.
 *   allow      only these client addresses, as prefixes: ["192.168.1.40", "192.168.2."]
 *   pasvPorts  [from, to]: ports for the data connections, if a firewall needs to know them
 *   maxFileMb  largest file accepted (default 50)
 *   keepDays   received files are deleted after this many days (default 7)
 *
 * event "upload": { file, path, size, from, images? }   file is the name the device gave it
 *
 * It speaks plain FTP, as these devices do: the password crosses your network unencrypted. It can
 * only receive. Nothing can be listed, read, changed or deleted through it, and every file lands
 * under a name of pine's choosing inside the source's own folder.
 */
function passiveRange(value: unknown): [number, number] | undefined {
	if (value === undefined) return;
	if (!Array.isArray(value) || value.length !== 2 || !value.every((p) => Number.isInteger(p) && p > 0 && p <= 65535) || value[0] > value[1]) throw new Error('"pasvPorts" needs two ports from 1 to 65535, lowest first');
	return [value[0], value[1]];
}

export const type: SourceType = {
	summary: "an FTP drop: a small server that accepts uploads and nothing else. For cameras, doorbells and scanners whose only way of sending a file is \"upload to FTP server\"",
	options: Type.Object(
		{
			port: Type.Number({ description: "port to listen on, e.g. 2121" }),
			user: Type.Optional(Type.String({ description: 'user name the device logs in with. Default "device"' })),
			password: Type.Optional(Type.String({ description: "password the device logs in with, 8 characters or more. Leave it out and pine makes one", secret: true })),
			host: Type.Optional(Type.String({ description: 'address to listen on. Default "0.0.0.0", so that devices on the network reach it' })),
			allow: Type.Optional(Type.Array(Type.String(), { description: 'only these client addresses, as prefixes: ["192.168.1.40", "192.168.2."]' })),
			pasvPorts: Type.Optional(Type.Array(Type.Number(), { description: "[from, to]: ports for the data connections, if a firewall needs to know them" })),
			maxFileMb: Type.Optional(Type.Number({ description: "largest file accepted, in MB. Default 50" })),
			keepDays: Type.Optional(Type.Number({ description: "received files are deleted after this many days. Leave out: the owner's cleanup setting decides (7 days unless changed)" })),
		},
		{ additionalProperties: false },
	),
	plan(o, setup) {
		if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error(`"port" must be a port number, for example 2121`);
		if (o.password !== undefined && String(o.password).length < 8) throw new Error("the password must have 8 characters or more");
		passiveRange(o.pasvPorts);
		if (o.maxFileMb !== undefined && (!Number.isFinite(o.maxFileMb) || o.maxFileMb <= 0 || o.maxFileMb > 500)) throw new Error(`"maxFileMb" must be a number between 1 and 500`);
		const user = o.user ?? "device";
		return {
			options: { ...o, user, password: o.password ?? setup.random(9) },
			does: [`open an upload-only FTP server on port ${o.port} of this computer for the user "${user}"${o.password ? "" : " with a password made now"}${o.allow?.length ? `, for the addresses ${o.allow.join(", ")}` : ""}`],
			opens: true,
			tell: `The device uploads to port ${o.port} as user "${user}". The password is in pine's .env file as ${setup.envName("password")}, where your owner reads it.`,
		};
	},
};

export default async function ftp(source: SourceApi): Promise<void> {
	const o = source.options;
	const port = Number(o.port);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`needs "port" (for example 2121)`);
	const user = String(o.user ?? "");
	const password = String(o.password ?? "");
	if (!user || password.length < 8) throw new Error(`needs "user" and a "password" of 8 characters or more: without them anyone on the network could hand files to your agents`);
	source.secret(password);
	const host = String(o.host ?? "0.0.0.0");
	const allow: string[] = (Array.isArray(o.allow) ? o.allow : []).map(String);
	const range = passiveRange(o.pasvPorts);
	const maxFileMb = Number(o.maxFileMb ?? 50);
	if (!Number.isFinite(maxFileMb) || maxFileMb <= 0 || maxFileMb > 500) throw new Error(`"maxFileMb" must be a number between 1 and 500`);
	const maxBytes = maxFileMb * 1024 * 1024;
	const dir = receivedDir(source);

	const plain = (addr: string | undefined) => (addr ?? "").replace(/^::ffff:/, "");
	const open = new Map<net.Socket, () => Promise<unknown>>();
	const activeData = new Set<net.Socket>();
	const cap = capped(60);
	let counter = 0;

	const server = net.createServer((control) => {
		const remote = plain(control.remoteAddress);
		if (open.size >= 20 || (allow.length && !allow.some((a) => remote === a || (/[.:]$/.test(a) && remote.startsWith(a))))) return void control.destroy();
		open.set(control, () => busy);
		control.setTimeout(120_000, () => control.destroy());
		control.setEncoding("utf8");
		let name = "";
		let authed = false;
		let failures = 0;
		let closed = false;
		let cwd = "/";
		let passive: net.Server | undefined;
		let data: Promise<net.Socket> | undefined;
		let activeSock: net.Socket | undefined;
		const say = (line: string) => control.writable && control.write(`${line}\r\n`);
		const closeControl = (line: string) => {
			if (closed) return;
			closed = true;
			control.pause();
			say(line);
			control.end(() => control.destroy());
		};
		const closePassive = () => {
			passive?.close();
			passive = undefined;
			data?.then((s) => s.destroy()).catch(() => {});
			data = undefined;
			activeSock?.destroy();
			activeSock = undefined;
		};
		control.on("close", () => {
			closed = true;
			open.delete(control);
			closePassive();
		});
		control.on("error", () => {});

		/** Open a port for the next transfer. Only the device on the control connection may connect to it. */
		const listen = async (): Promise<number> => {
			closePassive();
			const s = net.createServer();
			passive = s;
			let settled = false;
			data = new Promise<net.Socket>((resolve, reject) => {
				const timer = setTimeout(() => {
					if (settled) return;
					settled = true;
					s.close();
					reject(new Error("no data connection"));
				}, 20_000);
				s.on("connection", (sock) => {
					sock.on("error", () => {});
					if (settled || plain(sock.remoteAddress) !== remote) return void sock.destroy();
					settled = true;
					clearTimeout(timer);
					s.close();
					sock.setTimeout(60_000, () => sock.destroy());
					activeData.add(sock);
					sock.once("close", () => activeData.delete(sock));
					resolve(sock);
				});
				s.once("close", () => {
					clearTimeout(timer);
					if (!settled) reject(new Error("no data connection"));
				});
			});
			data.catch(() => {});
			const tryPort = async (p: number) => {
				// A failed bind must also remove the listening handler before we try another port.
				s.listen(p, plain(control.localAddress));
				await once(s, "listening");
				s.on("error", () => s.close());
				return (s.address() as net.AddressInfo).port;
			};
			try {
				if (!range) return await tryPort(0);
				for (let p = range[0]; p <= range[1] && !control.destroyed; p++) {
					try {
						return await tryPort(p);
					} catch (e) {
						if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
					}
				}
				throw new Error("no free data port");
			} catch (e) {
				settled = true;
				closePassive();
				throw e;
			}
		};

		const receive = async (given: string) => {
			if (!data) return say("425 Use PASV first");
			const wanted = path.posix.join(cwd, given);
			const clean = path.basename(given).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(-80) || "file";
			const target = path.join(dir, `${Date.now().toString(36)}${(counter++).toString(36)}-${clean}`);
			say("150 Send it");
			let sock: net.Socket;
			try {
				sock = await data;
			} catch {
				return say("425 No data connection");
			}
			data = undefined;
			if (control.destroyed) return void sock.destroy();
			if (sock.destroyed) return say("425 No data connection");
			activeSock = sock;
			let size = 0;
			let file: fs.promises.FileHandle | undefined;
			let complete = false;
			try {
				// Until the exclusive open succeeds the target isn't ours to remove, even on error.
				file = await fs.promises.open(target, "wx", 0o600);
				sock.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > maxBytes) sock.destroy();
				});
				// A reset or timeout is not an EOF: never report a partial file as a successful upload.
				await pipeline(sock, file.createWriteStream());
				complete = size > 0 && size <= maxBytes;
			} catch {
				sock.destroy();
			} finally {
				activeSock = undefined;
				if (file && !complete) {
					await file.close();
					await fs.promises.rm(target, { force: true });
				}
			}
			if (!complete) return say(size > maxBytes ? "552 File too large" : file && !size ? "451 Nothing received" : "451 Write failed");
			say("226 Stored");
			if (control.destroyed || !cap.ok()) return;
			const dropped = cap.dropped();
			const mimeType = PICTURES[`image/${path.extname(clean).slice(1).toLowerCase()}`];
			try {
				source.emit("upload", { file: wanted, path: target, size, from: remote, ...(dropped ? { dropped } : {}), images: mimeType && size < 10 * 1024 * 1024 ? [{ path: target, mimeType }] : undefined });
			} catch (e) {
				source.log.warn("could not report an upload", errText(e));
			}
		};

		const handle = async (line: string) => {
			if (closed || control.destroyed) return;
			const [verb, ...rest] = line.trim().split(" ");
			const arg = rest.join(" ");
			const cmd = verb.toUpperCase();
			if (cmd === "QUIT") return closeControl("221 Bye");
			if (cmd === "USER") return void ((name = arg), say("331 Password"));
			if (cmd === "PASS") {
				authed = timingSafeEqual(name, user) && timingSafeEqual(arg, password);
				if (authed) return say("230 Welcome");
				if (++failures >= 3) return closeControl("530 Bye");
				return say("530 Login incorrect");
			}
			if (cmd === "SYST") return say("215 UNIX Type: L8");
			if (cmd === "FEAT") return say("211-Features:\r\n PASV\r\n EPSV\r\n UTF8\r\n211 End");
			if (!authed) return say("530 Log in first");
			switch (cmd) {
				case "OPTS":
				case "TYPE":
				case "MODE":
				case "STRU":
				case "NOOP":
				case "ALLO":
					return say("200 OK");
				case "PWD":
				case "XPWD":
					return say(`257 "${cwd}"`);
				case "CWD":
				case "XCWD": {
					const next = path.posix.resolve(cwd, arg || "/");
					if (next.length > 8192) return say("550 Not available");
					cwd = next;
					return say("250 OK");
				}
				case "CDUP":
					cwd = path.posix.resolve(cwd, "..");
					return say("250 OK");
				// Folders exist only as part of the name a file is reported under.
				case "MKD":
				case "XMKD":
					return say(`257 "${path.posix.resolve(cwd, arg)}"`);
				case "PASV": {
					const ip = plain(control.localAddress).split(".");
					if (ip.length !== 4) return say("425 Use EPSV");
					const p = await listen();
					return say(`227 Entering Passive Mode (${ip.join(",")},${p >> 8},${p & 255})`);
				}
				case "EPSV":
					return say(`229 Entering Extended Passive Mode (|||${await listen()}|)`);
				case "STOR":
				case "APPE":
				case "STOU":
					return receive(arg || "file");
				case "LIST":
				case "NLST":
				case "MLSD": {
					// Always empty: this server gives nothing back.
					if (!data) return say("425 Use PASV first");
					say("150 Here it comes");
					const sock = await data.catch(() => undefined);
					data = undefined;
					sock?.end();
					return say("226 Done");
				}
				// Some devices upload under a temporary name and rename afterwards. The file is already reported; say yes.
				case "RNFR":
					return say("350 Ready");
				case "RNTO":
				case "DELE":
				case "RMD":
				case "SITE":
					return say("250 OK");
				case "SIZE":
				case "MDTM":
				case "RETR":
					return say("550 Not available");
				default:
					return say("502 Not implemented");
			}
		};

		let buffer = "";
		let queued = 0;
		let busy: Promise<unknown> = Promise.resolve();
		control.on("data", (chunk: string) => {
			if (closed) return;
			buffer += chunk;
			if (buffer.length > 8192) return void control.destroy();
			let i: number;
			while (!closed && (i = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, i).replace(/\r$/, "");
				buffer = buffer.slice(i + 1);
				if (++queued > 64) return void control.destroy();
				control.pause();
				busy = busy
					.then(() => handle(line))
					.catch((e) => (source.log.debug("ftp command failed", errText(e)), say("451 Failed")))
					.finally(() => {
						queued--;
						if (closed || queued) return;
						if (control.writableNeedDrain) control.once("drain", () => control.resume());
						else control.resume();
					});
			}
		});
		say("220 pine file drop");
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => {
			server.removeListener("error", reject);
			server.on("error", (e) => source.log.warn("ftp server error", errText(e)));
			resolve();
		});
	});
	source.onStop(async () => {
		const pending = Array.from(open.values(), (busy) => busy());
		for (const s of open.keys()) s.destroy();
		for (const s of activeData) s.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await Promise.allSettled(pending);
	});
	source.log.info(`accepting uploads on ${host}:${port}`);
}
