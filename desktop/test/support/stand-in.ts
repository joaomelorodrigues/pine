// A stand-in for the access host, for tests only: it has the real store, the real native access
// server and the pairing handler it is given, and no network. It says it waits at once, and a
// "phone" of its own plays the browser over an in-memory stream. When a pairing is opened, the phone
// uses its link after a moment: it connects with the code, makes the pairing request as
// "Stand-in phone", and once allowed connects again as a paired device and stays connected.
import path from "node:path";
import { Duplex } from "node:stream";
import type { Host } from "../../../src/access/control.ts";
import { ACCESS_FILE, type AccessHostOptions, fileVault, type HostStatus } from "../../../src/access/host.ts";
import { createNativeAccessServer, httpDaemonBackend } from "../../../src/access/native.ts";
import type { BulkChannel } from "../../../src/access/peer.ts";
import { AccessStore } from "../../../src/access/store.ts";
import {
	type NativeAccessClient,
	connectNativeAccess,
	newNativeClientKey,
	pairNativeAccess,
} from "./native-client.ts";

/** The name the stand-in phone gives itself. */
export const STAND_IN_NAME = "Stand-in phone";

/**
 * Two ends of an in-memory stream whose bytes arrive on a later turn of the event loop, as a
 * socket's or a data channel's do. The tests use it too.
 */
export function duplexPair(): [Duplex, Duplex] {
	const other = new Map<Duplex, Duplex>();
	const make = () =>
		new Duplex({
			read() {},
			write(chunk, _encoding, done) {
				const to = other.get(this)!;
				setImmediate(() => {
					if (!to.destroyed) to.push(chunk);
					done();
				});
			},
			final(done) {
				const to = other.get(this)!;
				setImmediate(() => {
					to.push(null);
					done();
				});
			},
			destroy(err, done) {
				const to = other.get(this)!;
				setImmediate(() => to.destroy());
				done(err);
			},
		});
	const a = make();
	const b = make();
	other.set(a, b).set(b, a);
	return [a, b];
}

/** Two ends of an in-memory `BulkChannel` whose frames arrive on a later turn of the event loop. */
export function bulkPair(): [BulkChannel, BulkChannel] {
	let closed = false;
	const listenersA: Array<(frame: Buffer) => void> = [];
	const listenersB: Array<(frame: Buffer) => void> = [];
	const make = (own: Array<(frame: Buffer) => void>, peer: Array<(frame: Buffer) => void>): BulkChannel => ({
		async send(frame) {
			if (closed) throw new Error("bulk channel closed");
			const copy = Buffer.from(frame);
			await new Promise<void>((resolve) =>
				setImmediate(() => {
					if (!closed) for (const fn of peer) fn(copy);
					resolve();
				}),
			);
		},
		onMessage(cb) {
			own.push(cb);
		},
		close() {
			closed = true;
		},
	});
	return [make(listenersA, listenersB), make(listenersB, listenersA)];
}

export async function startStandIn(options: AccessHostOptions & { waitMs?: number }): Promise<Host> {
	const origin = new URL(options.service).origin;
	const store = options.store ?? (await AccessStore.open(options.vault ?? fileVault(path.join(options.folder!, options.cipher ? ACCESS_FILE.sealed : ACCESS_FILE.plain), options.cipher)));
	const machineId = store.machineId();
	const pairing = options.pairing ? options.pairing({ store, service: origin, cut: (id) => server.cut(id) }) : undefined;
	const server = createNativeAccessServer({
		store,
		backend: options.backend ?? httpDaemonBackend(options.daemon),
		pairing,
		report: (event) => {
			if (event.kind === "connected") void store.seen(event.id, event.at).catch(() => {});
			options.report?.(event);
		},
	});
	let status: HostStatus = "connecting";
	let stopped = false;
	const clients = new Set<NativeAccessClient>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	setImmediate(() => {
		if (stopped) return;
		status = "waiting";
		options.onStatus?.(status);
	});

	async function play(link: string) {
		const code = link.slice(link.lastIndexOf(".") + 1);
		const key = newNativeClientKey();
		const [hostCtrl, phoneCtrl] = duplexPair();
		const [hostBulk, phoneBulk] = bulkPair();
		if (!server.accept(hostCtrl, hostBulk, { path: "lan" })) return;
		const answer = await pairNativeAccess(phoneCtrl, {
			machineId,
			mode: "code",
			secret: code,
			name: STAND_IN_NAME,
			key,
		});
		phoneBulk.close();
		if (!answer.ok || stopped) return;
		const [hostCtrl2, phoneCtrl2] = duplexPair();
		const [hostBulk2, phoneBulk2] = bulkPair();
		if (!server.accept(hostCtrl2, hostBulk2, { path: "lan" })) return;
		const client = await connectNativeAccess(phoneCtrl2, phoneBulk2, { machineId, key });
		clients.add(client);
		void client.closed.then(() => clients.delete(client));
	}

	return {
		machineId,
		service: origin,
		store,
		server,
		status: () => status,
		connected: () => server.connected().map(({ id, tag }) => ({ id, path: (tag as { path?: "lan" } | undefined)?.path })),
		peers: () => clients.size,
		async remove(id) {
			const removed = await store.remove(id);
			server.cut(id);
			return removed;
		},
		opened(link) {
			const wait = options.waitMs ?? 300;
			const timer = setTimeout(() => {
				timers.delete(timer);
				if (!stopped) void play(link).catch(() => {});
			}, wait);
			timers.add(timer);
		},
		async stop() {
			stopped = true;
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			for (const client of clients) client.close();
			server.close();
		},
	};
}
