// Shared pure-TypeScript wire codec for the native two-channel WebRTC access protocol
// (`pine-access-v2`, ADR 0014). Zero Node-only imports so the daemon host (`src/access/native.ts`)
// and the browser client (`web/src/native-access.ts`) share one single source of truth for
// constants, transcripts, Ed25519 blob parsing, control JSON framing, and bulk binary framing.

/** Protocol version negotiated in `hello`. */
export const NATIVE_PROTOCOL_VERSION = 2;
/** Maximum control JSON frame size (256 KiB). */
export const MAX_CONTROL_FRAME = 256 * 1024;
/** API responses up to this byte size return inline on `pine-control`; larger ones stream on `pine-bulk`. */
export const INLINE_LIMIT = 48 * 1024;
/** Bulk frame header: `[u32be streamId][u8 flags]`. */
export const BULK_HEADER_BYTES = 5;
/**
 * Maximum payload bytes per bulk frame (1024 B + 5 B header = 1029 B, fitting inside a single
 * `PEER_MTU = 1180` UDP/DTLS/SCTP packet). Avoiding multi-chunk SCTP fragmentation lets
 * `pine-control` interleave immediately even when the peer uses RFC 4960 (non-I-DATA) usrsctp.
 */
export const BULK_CHUNK_MAX = 1024;
export const BULK_DATA = 0;
export const BULK_END = 1;
export const BULK_ERROR = 2;
/** Per-stream receive/upload credit window on `pine-bulk` (32 KiB, ~2x cellular BDP) for flow control without bufferbloat. */
export const BULK_INITIAL_CREDIT = 32 * 1024;
/** Receiver sends `bulk_ack` once at least this many bytes (16 KiB) have been received/consumed on a stream. */
export const BULK_ACK_STEP = 16 * 1024;
/** Maximum concurrent in-flight requests per authenticated native session. */
export const MAX_INFLIGHT = 64;

/** Non-secret daemon info returned in `ready.info` (never includes `token` or `base`). */
export interface NativeInfo {
	mode?: string;
	home?: string;
	version?: string;
	started?: boolean | string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function concatBytes(chunks: Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

/** Parses a 51-byte RFC 8709 `ssh-ed25519` public key blob into its 32-byte raw public key. */
export function parseEd25519Blob(blob: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
	if (blob.length !== 51) return undefined;
	const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
	if (view.getUint32(0, false) !== 11) return undefined;
	if (decoder.decode(blob.subarray(4, 15)) !== "ssh-ed25519") return undefined;
	if (view.getUint32(15, false) !== 32) return undefined;
	return blob.slice(19, 51);
}

/** Pairing mode carried in a native `pair` frame (`code` from QR/link, or `nearby` from Bonjour). */
export type NativePairMode = "code" | "nearby";

/** Exact transcript signed by the client in `auth`. */
export function clientTranscript(machineId: string, clientId: string, clientNonce: string, hostNonce: string): Uint8Array<ArrayBuffer> {
	return encoder.encode(`pine-access-v2\nclient\n${machineId}\n${clientId}\n${clientNonce}\n${hostNonce}`);
}

/** Exact transcript signed by the host in `ready`. */
export function hostTranscript(machineId: string, clientId: string, hostNonce: string, clientNonce: string): Uint8Array<ArrayBuffer> {
	return encoder.encode(`pine-access-v2\nhost\n${machineId}\n${clientId}\n${hostNonce}\n${clientNonce}`);
}

/** Exact transcript signed by the client in `pair`. */
export function pairTranscript(
	machineId: string,
	clientId: string,
	mode: NativePairMode,
	secret: string,
	clientNonce: string,
	hostNonce: string,
): Uint8Array<ArrayBuffer> {
	return encoder.encode(`pine-access-v2\npair\n${machineId}\n${clientId}\n${mode}\n${secret}\n${clientNonce}\n${hostNonce}`);
}

/** Exact transcript signed by the host in `pair_code`. */
export function hostPairTranscript(machineId: string, clientId: string, hostNonce: string, clientNonce: string): Uint8Array<ArrayBuffer> {
	return encoder.encode(`pine-access-v2\npair-host\n${machineId}\n${clientId}\n${hostNonce}\n${clientNonce}`);
}

/** Length-prefixed JSON control frame (`[u32be length][utf8 json]`). */
export function encodeControlFrame(msg: Record<string, unknown>): Uint8Array<ArrayBuffer> {
	const payload = encoder.encode(JSON.stringify(msg));
	if (payload.length === 0 || payload.length > MAX_CONTROL_FRAME) {
		throw new Error(`control frame size out of bounds (${payload.length} bytes)`);
	}
	const frame = new Uint8Array(4 + payload.length);
	new DataView(frame.buffer).setUint32(0, payload.length, false);
	frame.set(payload, 4);
	return frame;
}

/** Self-contained binary frame on `pine-bulk`: `[u32be streamId][u8 flags][payload]`. */
export function encodeBulkFrame(streamId: number, flags: number, payload?: Uint8Array): Uint8Array<ArrayBuffer> {
	const bodyLen = payload?.length ?? 0;
	if (bodyLen > BULK_CHUNK_MAX) throw new Error(`bulk payload exceeds ${BULK_CHUNK_MAX} bytes`);
	const out = new Uint8Array(BULK_HEADER_BYTES + bodyLen);
	const view = new DataView(out.buffer);
	view.setUint32(0, streamId >>> 0, false);
	view.setUint8(4, flags & 0xff);
	if (payload && bodyLen) out.set(payload, BULK_HEADER_BYTES);
	return out;
}

/** Decodes one binary frame from `pine-bulk`. */
export function decodeBulkFrame(frame: Uint8Array): { streamId: number; flags: number; payload: Uint8Array } | undefined {
	if (frame.length < BULK_HEADER_BYTES) return undefined;
	const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
	return {
		streamId: view.getUint32(0, false),
		flags: view.getUint8(4),
		payload: frame.subarray(BULK_HEADER_BYTES),
	};
}

/** Parses a lower-cased header map from a JSON control frame. */
export function parseHeaders(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof v === "string") out[k.toLowerCase()] = v;
	}
	return out;
}

/** Incremental length-prefixed JSON frame reader on `pine-control`. */
export class ControlFrameReader {
	#chunks: Uint8Array[] = [];
	#buffered = 0;
	#failed = false;
	#onFrame: (msg: Record<string, unknown>) => void;
	#onError: (err: Error) => void;

	constructor(onFrame: (msg: Record<string, unknown>) => void, onError: (err: Error) => void) {
		this.#onFrame = onFrame;
		this.#onError = onError;
	}

	push(chunk: Uint8Array): void {
		if (this.#failed || !chunk.length) return;
		this.#chunks.push(chunk);
		this.#buffered += chunk.length;
		while (this.#buffered >= 4) {
			const merged = this.#chunks.length === 1 ? this.#chunks[0] : concatBytes(this.#chunks, this.#buffered);
			const len = new DataView(merged.buffer, merged.byteOffset, merged.byteLength).getUint32(0, false);
			if (len === 0 || len > MAX_CONTROL_FRAME) {
				this.#failed = true;
				this.#chunks = [];
				this.#buffered = 0;
				this.#onError(new Error(`invalid control frame length: ${len}`));
				return;
			}
			if (merged.length < 4 + len) {
				this.#chunks = [merged];
				return;
			}
			const body = merged.subarray(4, 4 + len);
			const rest = merged.subarray(4 + len);
			this.#chunks = rest.length ? [rest] : [];
			this.#buffered = rest.length;
			let parsed: unknown;
			try {
				parsed = JSON.parse(decoder.decode(body));
			} catch (e) {
				this.#failed = true;
				this.#onError(new Error(`invalid control JSON: ${e instanceof Error ? e.message : e}`));
				return;
			}
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				this.#failed = true;
				this.#onError(new Error("control frame must be a JSON object"));
				return;
			}
			this.#onFrame(parsed as Record<string, unknown>);
			if (this.#failed) return;
		}
	}
}
