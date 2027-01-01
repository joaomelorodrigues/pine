// The meeting service: a computer waits under its machine id after it proved it owns the key, a
// client that names the id is put through, and signaling messages cross both ways (the WebRTC
// offer, answer and candidates) until the two talk directly. When direct WebRTC cannot punch
// through (double CGNAT, strict 5G, UDP-blocked Wi-Fi), the client asks to switch into an
// end-to-end encrypted binary relay tunnel (`pine-relay-v1`) paired inside the same room. The
// service sees only opaque ciphertext bytes, keeps no storage, and logs nothing.
//
// Nothing of Cloudflare is in here. The meeting is driven by socket-like objects that keep a
// small note each (`Peer`): a Durable Object with hibernating WebSockets keeps the note as the
// socket's attachment (meet-object.ts), and a Node server keeps it in memory (`inMemory`). All
// the state there is lives in those notes, so that an object woken from hibernation, which has
// lost everything else, carries on: timers are a convenience, and every limit is checked again
// when a message comes.

/** The text a computer signs, before the challenge and the service's address. */
export const PROOF_PREFIX = "pine-meet-v1";

/** WebSocket close codes the computer and the browser read. */
export const CLOSE = {
	/** A message that is not one the service expects. */
	bad: 4400,
	/** The computer's proof was refused, or came too late. */
	proof: 4401,
	/** No computer waits under that id, or it left. */
	absent: 4404,
	/** The session ran out of time. */
	timeout: 4408,
	/** A newer proven socket for the same id took this one's place. */
	replaced: 4409,
	/** Over the service's limits: too many connections from the address, a message too big, too many messages. */
	limits: 4429,
};

export type Limits = {
	/** The largest signaling message, in UTF-8 bytes. */
	maxBytes: number;
	/** How many signals a session may carry, both ways together. */
	maxMessages: number;
	/** How long a signaling session lasts before switching to WebRTC or relay. */
	sessionMs: number;
	/** How long a computer has to prove its key. */
	proofMs: number;
	/** Largest encrypted binary frame carried on a relay tunnel (bytes). */
	maxRelayBytes: number;
	/** How long a relay client waits for the proven host to attach `/meet/relay`. */
	relayAttachMs: number;
	/** Maximum simultaneous active or pending relay tunnels per machine id. */
	maxRelays: number;
};

export const LIMITS: Limits = {
	maxBytes: 16 * 1024,
	maxMessages: 64,
	sessionMs: 30_000,
	proofMs: 10_000,
	maxRelayBytes: 128 * 1024,
	relayAttachMs: 15_000,
	maxRelays: 16,
};

/** What the meeting keeps about a socket: everything it knows. Small, for a hibernating socket's attachment. */
export type Note =
	| { k: string; role: "host"; at: number; nonce: string; origin: string; id: string; proven: boolean; relay?: true; gone?: true }
	| { k: string; role: "join"; at: number; s: string; n: number; gone?: true }
	| { k: string; role: "relay_client"; at: number; r: string; paired: boolean; gone?: true }
	| { k: string; role: "relay_host"; at: number; r: string; paired: boolean; gone?: true };

/** A socket of one machine id's meeting, with the note that is kept with it. */
export type Peer = {
	send(data: string | ArrayBuffer | Uint8Array): void;
	close(code: number, reason: string): void;
	note(): Note | null;
	keep(note: Note): void;
};

/** The open sockets of one machine id. */
export type Room = { peers(): Peer[] };

export type Options = { limits?: Partial<Limits>; now?: () => number };

/** A machine id: SHA-256 of an SSH public key blob, base64url without padding. */
export function isMachineId(id: unknown): id is string {
	return typeof id === "string" && /^[A-Za-z0-9_-]{43}$/.test(id);
}

/** A single-use relay attach token issued to the proven host (16 random bytes, base64url). */
export function isRelayToken(token: unknown): token is string {
	return typeof token === "string" && /^[A-Za-z0-9_-]{22}$/.test(token);
}

export type MeetRoute =
	| { kind: "host"; id: string }
	| { kind: "join"; id: string }
	| { kind: "relay"; id: string; r: string };

/** The route of a meeting request: `/meet/host?id=`, `/meet/join?id=`, or `/meet/relay?id=&r=`. */
export function route(url: URL): MeetRoute | null {
	const id = url.searchParams.get("id");
	if (!isMachineId(id)) return null;
	if (url.pathname === "/meet/host") return { kind: "host", id };
	if (url.pathname === "/meet/join") return { kind: "join", id };
	if (url.pathname === "/meet/relay") {
		const r = url.searchParams.get("r");
		return isRelayToken(r) ? { kind: "relay", id, r } : null;
	}
	return null;
}

export type IceServer = { urls: string | string[] };

/** A public STUN server, for a configuration that names none. */
export const DEFAULT_ICE: IceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

export function isIceServer(value: unknown): value is IceServer {
	if (!value || typeof value !== "object" || !("urls" in value)) return false;
	const { urls } = value;
	const url = (u: unknown) => typeof u === "string" && /^(stun|stuns|turn|turns):[^\s]+$/.test(u);
	return url(urls) || (Array.isArray(urls) && urls.length > 0 && urls.every(url));
}

/** What `GET /meet/config` answers: the servers that help a connection, and whether the SSH relay is on. */
export function meetConfig(ice: unknown, relay: boolean): { ice: IceServer[]; relay: boolean } {
	const valid = Array.isArray(ice) && ice.length > 0 && ice.every(isIceServer);
	return { ice: valid ? ice.map(({ urls }) => ({ urls })) : DEFAULT_ICE, relay };
}

function random(bytes: number) {
	return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function base64url(bytes: Uint8Array) {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(text: unknown): Uint8Array<ArrayBuffer> | null {
	if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
	try {
		return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

/** The raw Ed25519 key of an SSH public key blob (RFC 8709), or null when it is anything else. */
function ed25519Of(blob: Uint8Array): Uint8Array<ArrayBuffer> | null {
	const name = new TextEncoder().encode("ssh-ed25519");
	if (blob.length !== 4 + name.length + 4 + 32) return null;
	const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
	if (view.getUint32(0) !== name.length || view.getUint32(4 + name.length) !== 32) return null;
	if (!name.every((byte, i) => blob[4 + i] === byte)) return null;
	return blob.slice(8 + name.length);
}

/** Whether a proof is a valid signature, by the key whose fingerprint is `id`, over the challenge and the service's address. */
async function proves(proof: { key?: unknown; sig?: unknown }, id: string, nonce: string, origin: string) {
	const blob = fromBase64(proof.key);
	const sig = fromBase64(proof.sig);
	if (!blob || !sig || sig.length !== 64) return false;
	const raw = ed25519Of(blob);
	if (!raw) return false;
	const fingerprint = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", blob)));
	if (fingerprint !== id) return false;
	try {
		const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
		return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(`${PROOF_PREFIX}\n${nonce}\n${origin}`));
	} catch {
		return false;
	}
}

function parse(data: unknown): Record<string, unknown> | null {
	if (typeof data !== "string") return null;
	try {
		const value = JSON.parse(data);
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

const encoder = new TextEncoder();

/** One machine id's meeting, over the sockets of its room. */
export function meeting(room: Room, options: Options = {}) {
	const limits = { ...LIMITS, ...options.limits };
	const now = options.now ?? Date.now;

	// Reading a note deserializes a socket attachment. Read it once per scan.
	function* live() {
		for (const peer of room.peers()) {
			const note = peer.note();
			if (note && !note.gone) yield { peer, note };
		}
	}
	const find = (match: (note: Note) => boolean) => {
		for (const { peer, note } of live()) if (match(note)) return peer;
	};
	const byKey = (k: string) => find((n) => n.k === k);
	const waiting = () => find((n) => n.role === "host" && n.proven);
	const browser = (s: unknown) => find((n) => n.role === "join" && n.s === s);
	const relayPartner = (role: "relay_client" | "relay_host", r: string) =>
		find((n) => n.role === role && n.r === r && n.paired);
	const pendingRelayClient = (r: string) => find((n) => n.role === "relay_client" && n.r === r && !n.paired);

	// Timers keep the object awake. Drop each one as soon as its proof or meeting ends.
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	const cancel = (k: string) => {
		clearTimeout(timers.get(k));
		timers.delete(k);
	};
	// Pending inline push actions awaiting a `push_action_ack` frame from the proven host socket.
	const pendingActions = new Map<string, { resolve: (res: { status: number; body: Record<string, unknown> }) => void; timer: ReturnType<typeof setTimeout> }>();
	const MAX_PENDING_ACTIONS = 32;
	const failPendingActions = (status: number, error: string) => {
		for (const [id, entry] of pendingActions) {
			clearTimeout(entry.timer);
			pendingActions.delete(id);
			entry.resolve({ status, body: { ok: false, error } });
		}
	};
	const leave = (peer: Peer, code: number, reason: string) => {
		const note = peer.note();
		if (note) {
			cancel(note.k);
			peer.keep({ ...note, gone: true });
		}
		try {
			peer.close(code, reason);
		} catch {}
	};

	/** A protocol error ends the other half of a meeting just as a socket closing does. */
	const departed = (note: Note) => {
		if (note.role === "join") waiting()?.send(JSON.stringify({ t: "close", s: note.s }));
		else if (note.role === "relay_client") {
			if (note.paired) {
				const partner = relayPartner("relay_host", note.r);
				if (partner) leave(partner, 1000, "The other side left.");
			}
		} else if (note.role === "relay_host") {
			if (note.paired) {
				const partner = relayPartner("relay_client", note.r);
				if (partner) leave(partner, 1000, "The other side left.");
			}
		} else if (note.proven) {
			failPendingActions(503, "offline");
			for (const { peer, note: other } of live()) {
				if (other.role === "join" || (other.role === "relay_client" && !other.paired)) {
					leave(peer, CLOSE.absent, "The computer left.");
				}
			}
		}
	};
	const end = (peer: Peer, code: number, reason: string) => {
		const note = peer.note();
		leave(peer, code, reason);
		if (note) departed(note);
	};

	/** Whether a session may carry one more message of this size; ends it when not. */
	const admit = (peer: Peer, size: number) => {
		const note = peer.note();
		if (note?.role !== "join") return false;
		if (now() - note.at > limits.sessionMs) return end(peer, CLOSE.timeout, "The meeting took too long."), false;
		if (size > limits.maxBytes) return end(peer, CLOSE.limits, "A message was too big."), false;
		if (note.n + 1 > limits.maxMessages) return end(peer, CLOSE.limits, "Too many messages."), false;
		peer.keep({ ...note, n: note.n + 1 });
		return true;
	};

	const MAX_UNPROVEN_HOSTS = 4;
	const MAX_JOINERS = 16;

	const later = (k: string, ms: number, then: () => void) => {
		const timer = setTimeout(() => {
			timers.delete(k);
			then();
		}, ms);
		timers.set(k, timer);
		timer.unref?.();
	};

	/** Reap expired unproven hosts, joiners, and unpaired relay clients even if in-memory timers were dropped across DO hibernation. */
	const sweep = () => {
		const t = now();
		for (const { peer: p, note: n } of live()) {
			if (n.role === "host" && !n.proven && t - n.at > limits.proofMs) leave(p, CLOSE.proof, "No proof in time.");
			else if (n.role === "join" && t - n.at > limits.sessionMs) end(p, CLOSE.timeout, "The meeting took too long.");
			else if (n.role === "relay_client" && !n.paired && t - n.at > limits.relayAttachMs) {
				leave(p, CLOSE.timeout, "The computer did not attach the relay in time.");
			}
		}
	};

	const nextDeadline = (): number | undefined => {
		let earliest: number | undefined;
		for (const { note: n } of live()) {
			const at =
				n.role === "host" && !n.proven
					? n.at + limits.proofMs
					: n.role === "join"
						? n.at + limits.sessionMs
						: n.role === "relay_client" && !n.paired
							? n.at + limits.relayAttachMs
							: undefined;
			if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at;
		}
		return earliest;
	};

	async function fromMac(peer: Peer, note: Extract<Note, { role: "host" }>, data: string, size: number) {
		const message = parse(data);
		if (!note.proven) {
			if (now() - note.at > limits.proofMs || message?.t !== "proof" || !(await proves(message, note.id, note.nonce, note.origin))) {
				return leave(peer, CLOSE.proof, "The proof was refused.");
			}
			// A closed socket can still have its old attachment. Check the room again after verification.
			const current = byKey(note.k)?.note();
			if (current?.role !== "host" || current.proven) return;
			cancel(note.k);
			for (const { peer: other, note: n } of live()) {
				if (n.k === note.k) continue;
				if (n.role === "join" || (n.role === "relay_client" && !n.paired)) leave(other, CLOSE.absent, "The computer connected again; try again.");
				else if (n.role === "host" && n.proven) leave(other, CLOSE.replaced, "A newer connection for this computer took this one's place.");
			}
			peer.keep({ ...note, proven: true, ...(message.relay === true ? { relay: true as const } : {}) });
			peer.send(JSON.stringify({ t: "waiting" }));
			return;
		}
		if (message?.t === "push_action_ack" && typeof message.r === "string") {
			const entry = pendingActions.get(message.r);
			if (!entry) return;
			clearTimeout(entry.timer);
			pendingActions.delete(message.r);
			const rawStatus = typeof message.status === "number" && Number.isInteger(message.status) && message.status >= 200 && message.status <= 599 ? message.status : 500;
			const rawBody = message.body && typeof message.body === "object" && !Array.isArray(message.body) ? (message.body as Record<string, unknown>) : { ok: rawStatus >= 200 && rawStatus < 300 };
			entry.resolve({ status: rawStatus, body: rawBody });
			return;
		}
		if (!message || typeof message.s !== "string" || (message.t !== "signal" && message.t !== "close")) return end(peer, CLOSE.bad, "Not a message of the meeting.");
		const other = browser(message.s);
		// A session that ended meanwhile: the computer learns it from the close it was sent.
		if (!other) return;
		if (message.t === "close") return leave(other, 1000, "The computer ended the meeting.");
		if (!("d" in message) || !admit(other, size)) return;
		other.send(JSON.stringify({ t: "signal", d: message.d }));
	}

	function fromBrowser(peer: Peer, data: string, size: number) {
		const message = parse(data);
		if (message?.t === "relay") {
			const note = peer.note();
			if (note?.role !== "join") return;
			const host = waiting();
			const hostNote = host?.note();
			if (!host || hostNote?.role !== "host") return leave(peer, CLOSE.absent, "The computer left.");
			if (!hostNote.relay) return end(peer, CLOSE.bad, "This computer does not support relay fallback.");
			let relayCount = 0;
			for (const { note: n } of live()) {
				if (n.role === "relay_client") relayCount++;
			}
			if (relayCount >= limits.maxRelays) return end(peer, CLOSE.limits, "Too many relayed connections.");
			cancel(note.k);
			const r = random(16);
			peer.keep({ k: note.k, role: "relay_client", at: now(), r, paired: false });
			host.send(JSON.stringify({ t: "relay", s: note.s, r }));
			later(note.k, limits.relayAttachMs, () => {
				const p = byKey(note.k);
				const n = p?.note();
				if (p && n?.role === "relay_client" && !n.paired) leave(p, CLOSE.timeout, "The computer did not attach the relay in time.");
			});
			return;
		}
		if (!message || message.t !== "signal" || !("d" in message)) return end(peer, CLOSE.bad, "Not a message of the meeting.");
		if (!admit(peer, size)) return;
		const host = waiting();
		if (!host) return leave(peer, CLOSE.absent, "The computer left.");
		host.send(JSON.stringify({ t: "signal", s: (peer.note() as Extract<Note, { role: "join" }>).s, d: message.d }));
	}

	function fromRelay(peer: Peer, note: Extract<Note, { role: "relay_client" | "relay_host" }>, data: unknown) {
		if (!note.paired) return end(peer, CLOSE.bad, "Relay is not ready yet.");
		let bytes: Uint8Array;
		if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
		else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		else return end(peer, CLOSE.bad, "Relay carries binary frames only.");
		if (bytes.byteLength === 0 || bytes.byteLength > limits.maxRelayBytes) {
			return end(peer, CLOSE.limits, "A relay frame was too big.");
		}
		const partner = relayPartner(note.role === "relay_client" ? "relay_host" : "relay_client", note.r);
		if (!partner) return leave(peer, 1000, "The other side left.");
		partner.send(bytes);
	}

	/** Used both before a hibernating upgrade and when admitting a socket directly. */
	function refusal(kind: "host" | "join" | "relay", relayToken?: string): { code: number; reason: string } | null {
		sweep();
		let unproven = 0;
		let joiners = 0;
		let present = false;
		let matchingRelay = false;
		for (const { note } of live()) {
			if (note.role === "join") joiners++;
			else if (note.role === "host" && note.proven) present = true;
			else if (note.role === "host") unproven++;
			else if (kind === "relay" && note.role === "relay_client" && !note.paired && note.r === relayToken) matchingRelay = true;
		}
		if (kind === "relay") {
			if (!matchingRelay) return { code: CLOSE.absent, reason: "No relay session waits for that token." };
			return null;
		}
		if (kind === "join") {
			if (!present) return { code: CLOSE.absent, reason: "No computer waits under this id." };
			if (joiners >= MAX_JOINERS) return { code: CLOSE.limits, reason: "Too many browsers trying to connect." };
		} else if (unproven >= MAX_UNPROVEN_HOSTS) return { code: CLOSE.limits, reason: "Too many hosts trying to connect." };
		return null;
	}

	return {
		/** Whether a computer waits: a browser has someone to meet. */
		present: () => {
			sweep();
			return Boolean(waiting());
		},
		refusal,
		/** Close any unproven hosts or joiners past their deadline. */
		sweep,
		/** Earliest deadline (ms epoch) among active unproven hosts and joiners, for Durable Object alarms. */
		nextDeadline,
		/** A computer's socket: it is challenged, and waits once it proved its key. */
		host(peer: Peer, id: string, origin: string) {
			const no = refusal("host");
			if (no) return leave(peer, no.code, no.reason);
			const nonce = random(32);
			const k = random(12);
			peer.keep({ k, role: "host", at: now(), nonce, origin, id, proven: false });
			peer.send(JSON.stringify({ t: "challenge", nonce }));
			later(k, limits.proofMs, () => {
				const p = byKey(k);
				const n = p?.note();
				if (p && n?.role === "host" && !n.proven) leave(p, CLOSE.proof, "No proof in time.");
			});
		},
		/** A browser's socket: put through to the computer, or told there is none. */
		join(peer: Peer) {
			const no = refusal("join");
			if (no) return leave(peer, no.code, no.reason);
			const host = waiting()!;
			const hostNote = host.note();
			const s = random(16);
			const k = random(12);
			peer.keep({ k, role: "join", at: now(), s, n: 0 });
			host.send(JSON.stringify({ t: "open", s }));
			peer.send(JSON.stringify(hostNote?.role === "host" && hostNote.relay ? { t: "ready", relay: true } : { t: "ready" }));
			later(k, limits.sessionMs, () => {
				const p = byKey(k);
				const n = p?.note();
				if (p && n?.role === "join") end(p, CLOSE.timeout, "The meeting took too long.");
			});
		},
		/** A proven host's dedicated relay socket attaching to a waiting `relay_client` by single-use token `r`. */
		relay(peer: Peer, r: string) {
			const no = refusal("relay", r);
			if (no) return leave(peer, no.code, no.reason);
			const client = pendingRelayClient(r);
			const clientNote = client?.note();
			if (!client || clientNote?.role !== "relay_client" || clientNote.paired) {
				return leave(peer, CLOSE.absent, "No relay session waits for that token.");
			}
			cancel(clientNote.k);
			client.keep({ ...clientNote, paired: true });
			peer.keep({ k: random(12), role: "relay_host", at: now(), r, paired: true });
			const ready = JSON.stringify({ t: "relay_ready" });
			client.send(ready);
			peer.send(ready);
		},
		/** A message a socket sent: signaling JSON text, or binary frames on a paired relay tunnel. */
		async message(peer: Peer, data: unknown) {
			sweep();
			const note = peer.note();
			if (!note || note.gone) return;
			if (note.role === "relay_client" || note.role === "relay_host") {
				return fromRelay(peer, note, data);
			}
			if (typeof data !== "string") return end(peer, CLOSE.bad, "Not a message of the meeting.");
			// UTF-8 needs at least one byte per code unit. Don't encode an already oversized message.
			const max = note.role === "host" && note.proven ? Math.max(limits.maxBytes * 2, 64 * 1024) : limits.maxBytes;
			const size = data.length > max ? data.length : encoder.encode(data).length;
			if (size > max) return end(peer, note.role === "host" && !note.proven ? CLOSE.proof : CLOSE.limits, "A message was too big.");
			if (note.role === "host") return fromMac(peer, note, data, size);
			return fromBrowser(peer, data, size);
		},
		/**
		 * Forwards a signed, E2E-sealed mobile inline notification action to the proven host socket
		 * and waits briefly for its ack. Zero storage; returns 503 immediately if host is offline.
		 */
		pushAction(action: { deviceId: string; sealed: string; sig: string }, timeoutMs = 8_000): Promise<{ status: number; body: Record<string, unknown> }> {
			sweep();
			const host = waiting();
			if (!host) return Promise.resolve({ status: 503, body: { ok: false, error: "offline" } });
			if (pendingActions.size >= MAX_PENDING_ACTIONS) {
				return Promise.resolve({ status: 429, body: { ok: false, error: "too many pending actions" } });
			}
			const r = random(12);
			return new Promise((resolve) => {
				const timer = setTimeout(() => {
					pendingActions.delete(r);
					resolve({ status: 504, body: { ok: false, error: "timeout" } });
				}, timeoutMs);
				timer.unref?.();
				pendingActions.set(r, { resolve, timer });
				host.send(JSON.stringify({ t: "push_action", r, d: action.deviceId, s: action.sealed, g: action.sig }));
			});
		},
		/** A socket that closed. */
		closed(peer: Peer) {
			sweep();
			const note = peer.note();
			if (!note || note.gone) return;
			cancel(note.k);
			departed(note);
		},
	};
}

/** A socket as a Node server holds it (the `ws` package's, or any other): text/binary out, and a close. */
export type Plain = { send(data: string | ArrayBuffer | Uint8Array): void; close(code: number, reason: string): void };

/** What a server tells the meeting about one socket: what it sent, and that it closed. */
export type Connection = { message(data: unknown): Promise<void>; closed(): void };

/**
 * Meetings for every machine id, with the notes kept in memory: the meeting service as a Node
 * process serves it (tests, and nothing deployed). A server routes each WebSocket with `route()`,
 * hands it to `connect()`, and passes on its messages (text as a string, binary as Uint8Array/Buffer) and its close.
 */
export function inMemory(options: Options = {}) {
	const rooms = new Map<string, Set<{ peer: Peer }>>();
	const meetings = new Map<string, ReturnType<typeof meeting>>();
	const of = (id: string) => {
		let room = rooms.get(id);
		if (!room) {
			const entries = new Set<{ peer: Peer }>();
			rooms.set(id, (room = entries));
			meetings.set(id, meeting({ peers: () => [...entries].map((e) => e.peer) }, options));
		}
		return { entries: room, meet: meetings.get(id)! };
	};
	return {
		connect(kind: "host" | "join" | "relay", id: string, origin: string, socket: Plain, relayToken?: string): Connection {
			const { entries, meet } = of(id);
			let kept: Note | null = null;
			const entry = {
				peer: {
					send: (data: string | ArrayBuffer | Uint8Array) => socket.send(data),
					close: (code: number, reason: string) => socket.close(code, reason),
					note: () => kept,
					keep: (note: Note) => void (kept = note),
				},
			};
			entries.add(entry);
			if (kind === "host") meet.host(entry.peer, id, origin);
			else if (kind === "relay") meet.relay(entry.peer, relayToken ?? "");
			else meet.join(entry.peer);
			return {
				message: (data) => meet.message(entry.peer, data),
				closed: () => {
					meet.closed(entry.peer);
					entries.delete(entry);
					if (entries.size === 0) {
						rooms.delete(id);
						meetings.delete(id);
					}
				},
			};
		},
	};
}
