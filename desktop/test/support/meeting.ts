// The meeting service for tests of browser access: the Worker's own meeting module
// (web/relay/src/meet.ts) behind an HTTP server and a WebSocket server on a loopback port, and a
// Node peer that plays the browser: it joins by machine id, makes the offer and the two native
// data channels (`pine-control` + `pine-bulk`), and runs `pine-access-v2` over them. Only tests
// import the Worker's source; the app never does.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import {
	connectNativeAccess,
	newNativeClientKey,
	pairNativeAccess,
	type NativeAccessClient,
	type NativeClientKey,
	type NativePairClientOptions,
	type NativePairClientResult,
} from "./native-client.ts";
import { type NativeChannels, offerNative, type Peer, type Signal } from "../../../src/access/peer.ts";

export { connectNativeAccess, newNativeClientKey, pairNativeAccess };
export type { NativeAccessClient, NativeClientKey, NativePairClientOptions, NativePairClientResult };

/** The part of the Worker's meeting module a Node server uses (web/relay/src/meet.ts). */
interface MeetModule {
	route(url: URL): { kind: "host" | "join"; id: string } | { kind: "relay"; id: string; r: string } | null;
	inMemory(): {
		connect(kind: "host" | "join" | "relay", id: string, origin: string, socket: { send(data: string | ArrayBuffer | Uint8Array): void; close(code: number, reason: string): void }, relayToken?: string): { message(data: unknown): Promise<void>; closed(): void };
	};
}

// Loaded by its address, so that the desktop's type check does not compile the Worker's source,
// which is checked in its own package against the Worker's types.
const MEET = new URL("../../../web/relay/src/meet.ts", import.meta.url).href;
const { inMemory, route } = (await import(MEET)) as MeetModule;

export interface Meeting {
	/** The service's address, as the app is given it. */
	url: string;
	/** How many host sockets came, in all. */
	hosts(): number;
	/** When each request for the configuration came. */
	configs(): number[];
	/** Every host socket is cut, as a service that went away would. */
	drop(): void;
	/** Stops answering: the address no longer takes connections. */
	close(): Promise<void>;
}

export interface MeetingOptions {
	/** Where a browser that joins `id` is sent instead: a service that lies about who is the computer. */
	swap?: (id: string) => string;
	/** What `/meet/config` answers. No STUN server by default: a test reaches no network. */
	config?: unknown;
	/** A port to listen on (a service that comes back where it was). */
	port?: number;
	/** The configuration answers 404, as a deployment without the meeting service does. */
	absent?: boolean;
}

export async function serveMeeting(options: MeetingOptions = {}): Promise<Meeting> {
	const meetings = inMemory();
	let hosts = 0;
	const configs: number[] = [];
	const hostSockets = new Set<import("ws").WebSocket>();
	const http: Server = createServer((req, res) => {
		if (req.url === "/meet/config") configs.push(Date.now());
		if (req.url === "/meet/config" && !options.absent) {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(options.config ?? { ice: [], relay: true }));
			return;
		}
		res.writeHead(404).end();
	});
	const wss = new WebSocketServer({ noServer: true });
	http.on("upgrade", (req, socket, head) => {
		const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
		const to = route(url);
		if (!to || options.absent) return socket.destroy();
		wss.handleUpgrade(req, socket, head, (ws) => {
			const id = to.kind === "join" && options.swap ? options.swap(to.id) : to.id;
			if (to.kind === "host") {
				hosts++;
				hostSockets.add(ws);
				ws.once("close", () => hostSockets.delete(ws));
			}
			const origin = `http://${req.headers.host}`;
			const connection = meetings.connect(
				to.kind,
				id,
				origin,
				{ send: (data) => ws.send(data), close: (code, reason) => ws.close(code, reason) },
				to.kind === "relay" ? to.r : undefined,
			);
			ws.on("message", (data, binary) => void connection.message(binary ? data : data.toString()));
			ws.once("close", () => connection.closed());
		});
	});
	await new Promise<void>((resolve) => http.listen(options.port ?? 0, "127.0.0.1", resolve));
	const port = (http.address() as AddressInfo).port;
	return {
		url: `http://127.0.0.1:${port}`,
		hosts: () => hosts,
		configs: () => [...configs],
		drop() {
			for (const ws of hostSockets) ws.terminate();
		},
		async close() {
			for (const ws of wss.clients) ws.terminate();
			wss.close();
			http.closeAllConnections();
			await new Promise<void>((resolve) => http.close(() => resolve()));
		},
	};
}

/** A browser that joined the meeting of `id`: its peer connection, and how its meeting socket ended. */
export interface Browser {
	peer: Peer;
	/** The close code of the meeting socket, once it closed. */
	closed: Promise<number>;
	/** The two native data channels (`pine-control` + `pine-bulk`), once open. */
	native: Promise<NativeChannels>;
	/** What the computer sent through the meeting (its description and candidates), in order. */
	received: Signal[];
	close(): void;
}

/** Joins the meeting of a machine id and makes a native offer (`pine-control` + `pine-bulk`), as the web client does. */
export function join(service: string, id: string): Browser {
	const ws = new WebSocket(`${service.replace(/^http/, "ws")}/meet/join?id=${id}`);
	const early: string[] = [];
	let ready = false;
	const send = (d: Signal) => {
		const text = JSON.stringify({ t: "signal", d });
		if (ready) ws.send(text);
		else early.push(text);
	};
	const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
	const received: Signal[] = [];
	let peer: Peer | undefined;
	ws.addEventListener("message", (e) => {
		const message = JSON.parse(String(e.data));
		if (message.t === "ready") {
			ready = true;
			for (const text of early.splice(0)) ws.send(text);
		} else if (message.t === "signal") (received.push(message.d), peer?.signal(message.d));
	});
	// The offer is made once the computer is there, as the web client does.
	const opened = new Promise<Peer>((resolve, reject) => {
		ws.addEventListener("message", (e) => {
			if (JSON.parse(String(e.data)).t !== "ready") return;
			peer = offerNative({ ice: [], send });
			resolve(peer);
		});
		closed.then((code) => reject(new Error(`the meeting closed with ${code}`)));
	});
	opened.catch(() => {});
	const native = opened.then((p) => p.native);
	native.catch(() => {});
	// A meeting that ends before the channels opened ends the attempt: nobody answers it any more.
	// Once they are open, the meeting has done its part and the browser ends it.
	let open = false;
	native.then(() => ((open = true), ws.close()), () => {});
	closed.then(() => !open && peer?.close());
	return {
		get peer() {
			return peer!;
		},
		closed,
		native,
		received,
		close() {
			ws.close();
			peer?.close();
		},
	};
}

/** Waits until `check` is true, a little at a time. */
export async function until(check: () => boolean, what: string, ms = 5000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}
