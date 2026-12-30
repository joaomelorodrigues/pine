// A2A v1.0 hybrid file-artifact wire encoding and chunked PeerChannel transfer (`a2a.artifact_read`).
// Built directly on top of the generic conversation `ArtifactStore` (`src/artifacts.ts`).
//
// Wire design:
// - <= INLINE_A2A_ARTIFACT_BYTES (256 KiB): inline base64 in `A2APart.raw` with `metadata: { artifactId, bytes, sha256 }`
//   (also readable via `a2a.artifact_read`).
// - > 256 KiB (up to ARTIFACT_HARD_BYTES = 2 GiB): `A2APart.url = "pine-a2a://artifact/<id>"` pulled on demand
//   in 256 KiB chunks via `a2a.artifact_read`, streamed disk-to-disk with streaming SHA-256 verification.
import crypto from "node:crypto";
import fs from "node:fs";
import { parseA2AArtifactUrl, PINE_A2A_ARTIFACT_SCHEME } from "./a2a-sanitize.ts";
import type { A2AArtifact, A2APart, A2ATask } from "./a2a-webrtc.ts";
import {
	ARTIFACT_ID_RE,
	type ArtifactScope,
	type ArtifactStore,
	safeArtifactFilename,
	type StagedArtifactRecord,
} from "./artifacts.ts";
import { ARTIFACT_HARD_BYTES, HAND_FILES } from "./handover.ts";
import { type PeerChannel, PeerError } from "./peer-protocol.ts";

/** Inline base64 threshold inside an A2A v1.0 `A2APart.raw` (256 KiB). Larger files use chunked pull. */
export const INLINE_A2A_ARTIFACT_BYTES = 256 * 1024;

/** Default pull chunk size for `a2a.artifact_read` over WebRTC PeerChannel (256 KiB). */
export const A2A_ARTIFACT_CHUNK_BYTES = 256 * 1024;

/** Hard upper bound on a single `a2a.artifact_read` chunk request (512 KiB). */
export const MAX_A2A_ARTIFACT_CHUNK_BYTES = 512 * 1024;

/** Rolling hourly chunk-pull limit for non-owner room guests (~600 MiB/h at 256 KiB/chunk). */
export const DEFAULT_A2A_ARTIFACT_GUEST_READ_RATE = 2400;

/** Rolling hourly chunk-pull limit for owner-trusted peers (~4 GiB/h at 256 KiB/chunk). */
export const DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE = 16_000;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface A2AArtifactReadRequest {
	artifactId: string;
	offset: number;
	length?: number;
}

export interface A2AArtifactReadResponse {
	artifactId: string;
	offset: number;
	dataBase64: string;
	totalBytes: number;
	sha256: string;
	eof: boolean;
}

export interface ExtractedA2AFilePart {
	artifactId: string;
	name: string;
	mediaType: string;
	bytes: number;
	sha256: string;
	inlineBase64?: string;
	chunked: boolean;
}

/** Build an A2A v1.0 file `A2APart` for a staged artifact (inline `raw` <= 256 KiB, `pine-a2a://artifact/<id>` above). */
export function buildA2AFilePart(rec: StagedArtifactRecord, inlineBytes?: Buffer): A2APart {
	const isInline = Boolean(inlineBytes && inlineBytes.length <= INLINE_A2A_ARTIFACT_BYTES);
	return {
		...(isInline
			? { raw: inlineBytes!.toString("base64") }
			: { url: `${PINE_A2A_ARTIFACT_SCHEME}${rec.id}` }),
		filename: rec.name,
		mediaType: rec.mediaType,
		metadata: {
			artifactId: rec.id,
			bytes: rec.bytes,
			sha256: rec.sha256,
			chunked: !isInline,
			transfer: "a2a.artifact_read",
		},
	};
}

/** Build an A2A v1.0 `A2AArtifact` envelope carrying one or more file parts. */
export function buildA2AFileArtifact(artifactId: string, parts: A2APart[], name = "files"): A2AArtifact {
	return {
		artifactId,
		name,
		parts,
	};
}

/** Extract validated file parts from a completed A2A v1.0 `A2ATask` (ignoring unsafe URLs or malformed metadata). */
export function extractA2AFileParts(task: A2ATask): ExtractedA2AFilePart[] {
	const out: ExtractedA2AFilePart[] = [];
	const seen = new Set<string>();
	for (const art of task.artifacts ?? []) {
		for (const part of art.parts ?? []) {
			const meta = part.metadata && typeof part.metadata === "object" ? (part.metadata as Record<string, unknown>) : undefined;
			const urlId = parseA2AArtifactUrl(part.url);
			const metaId = typeof meta?.artifactId === "string" && ARTIFACT_ID_RE.test(meta.artifactId) ? meta.artifactId : undefined;
			const artifactId = urlId ?? metaId;
			if (!artifactId || seen.has(artifactId)) continue;
			const bytes = typeof meta?.bytes === "number" && Number.isFinite(meta.bytes) ? Math.floor(meta.bytes) : undefined;
			const sha256 = typeof meta?.sha256 === "string" && SHA256_HEX_RE.test(meta.sha256.toLowerCase()) ? meta.sha256.toLowerCase() : undefined;
			if (bytes === undefined || bytes < 0 || bytes > ARTIFACT_HARD_BYTES || !sha256) continue;
			const inlineBase64 = typeof part.raw === "string" && part.raw.length > 0 ? part.raw : undefined;
			if (!inlineBase64 && !urlId) continue;
			seen.add(artifactId);
			out.push({
				artifactId,
				name: safeArtifactFilename(part.filename),
				mediaType:
					typeof part.mediaType === "string" && part.mediaType.trim() && !/html|svg|javascript|ecmascript/i.test(part.mediaType)
						? part.mediaType.trim().slice(0, 128)
						: "application/octet-stream",
				bytes,
				sha256,
				...(inlineBase64 ? { inlineBase64 } : {}),
				chunked: !inlineBase64,
			});
			if (out.length >= HAND_FILES) return out;
		}
	}
	return out;
}

/** Read inline bytes if `<= INLINE_A2A_ARTIFACT_BYTES`, else `undefined`. */
export function readArtifactInlineBytes(store: ArtifactStore, id: string): Buffer | undefined {
	const rec = store.get(id);
	if (!rec || rec.bytes > INLINE_A2A_ARTIFACT_BYTES) return undefined;
	try {
		return fs.readFileSync(store.blobPath(id));
	} catch {
		return undefined;
	}
}

/** Stateless byte-chunk reader backing the `a2a.artifact_read` PeerChannel RPC. */
export function readArtifactChunk(
	store: ArtifactStore,
	params: Record<string, unknown>,
	access: { grantId?: string; conversation?: { agent: string; session: string } },
): A2AArtifactReadResponse {
	const artifactId = typeof params.artifactId === "string" ? params.artifactId.trim() : "";
	if (!ARTIFACT_ID_RE.test(artifactId)) {
		throw new PeerError("bad_request", "invalid artifactId");
	}
	const offset = typeof params.offset === "number" && Number.isFinite(params.offset) ? Math.floor(params.offset) : -1;
	if (offset < 0) {
		throw new PeerError("bad_request", "offset must be a non-negative integer");
	}
	const rawLen = params.length === undefined ? A2A_ARTIFACT_CHUNK_BYTES : Number(params.length);
	if (!Number.isFinite(rawLen) || rawLen <= 0 || rawLen > MAX_A2A_ARTIFACT_CHUNK_BYTES) {
		throw new PeerError("bad_request", `length must be between 1 and ${MAX_A2A_ARTIFACT_CHUNK_BYTES}`);
	}
	const length = Math.floor(rawLen);
	if (!store.canRead(artifactId, access)) {
		throw new PeerError("forbidden", "artifact not accessible for this grant or room");
	}
	const rec = store.get(artifactId);
	if (!rec) {
		throw new PeerError("forbidden", "artifact not found");
	}
	if (offset > rec.bytes) {
		throw new PeerError("bad_request", "offset exceeds artifact size");
	}
	store.touch(rec.id);
	const remaining = rec.bytes - offset;
	const toRead = Math.min(length, remaining);
	if (toRead <= 0) {
		return {
			artifactId: rec.id,
			offset,
			dataBase64: "",
			totalBytes: rec.bytes,
			sha256: rec.sha256,
			eof: true,
		};
	}
	const buf = Buffer.allocUnsafe(toRead);
	const fd = fs.openSync(store.blobPath(rec.id), "r");
	let bytesRead = 0;
	try {
		bytesRead = fs.readSync(fd, buf, 0, toRead, offset);
	} finally {
		fs.closeSync(fd);
	}
	const slice = bytesRead === toRead ? buf : buf.subarray(0, bytesRead);
	return {
		artifactId: rec.id,
		offset,
		dataBase64: slice.toString("base64"),
		totalBytes: rec.bytes,
		sha256: rec.sha256,
		eof: offset + bytesRead >= rec.bytes,
	};
}

/**
 * Pull an artifact over an authenticated `PeerChannel` via `a2a.artifact_read` (or decode inline base64),
 * streaming disk-to-disk into `store` with exact byte count and streaming SHA-256 verification.
 */
export async function pullArtifactFromChannel(
	store: ArtifactStore,
	channel: PeerChannel,
	part: {
		artifactId: string;
		name: string;
		mediaType?: string;
		bytes: number;
		sha256: string;
		inlineBase64?: string;
	},
	opts: {
		scope: ArtifactScope;
		preserveId?: boolean;
		maxBytes?: number;
		signal?: AbortSignal;
	},
): Promise<StagedArtifactRecord> {
	const maxBytes = Math.min(opts.maxBytes ?? ARTIFACT_HARD_BYTES, ARTIFACT_HARD_BYTES);
	if (!ARTIFACT_ID_RE.test(part.artifactId)) {
		throw new PeerError("bad_request", "invalid artifact id");
	}
	if (!Number.isFinite(part.bytes) || part.bytes < 0 || part.bytes > maxBytes) {
		throw new PeerError("bad_request", `artifact "${part.name}" exceeds maximum allowed size`);
	}
	const expectedSha = part.sha256.toLowerCase();
	if (!SHA256_HEX_RE.test(expectedSha)) {
		throw new PeerError("bad_request", `artifact "${part.name}" has invalid sha256`);
	}

	if (part.inlineBase64 !== undefined && part.bytes <= INLINE_A2A_ARTIFACT_BYTES) {
		const buf = Buffer.from(part.inlineBase64, "base64");
		if (buf.length !== part.bytes) {
			throw new PeerError("bad_request", `inline artifact "${part.name}" size mismatch`);
		}
		const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
		if (actualSha !== expectedSha) {
			throw new PeerError("bad_request", `inline artifact "${part.name}" sha256 mismatch`);
		}
		return store.stageFromBuffer(buf, {
			...(opts.preserveId ? { id: part.artifactId } : {}),
			name: part.name,
			mediaType: part.mediaType,
			scope: opts.scope,
		});
	}

	const tmp = store.allocTempPath();
	const hash = crypto.createHash("sha256");
	const headChunks: Buffer[] = [];
	let headLen = 0;
	let received = 0;
	const fd = fs.openSync(tmp, "w", 0o600);
	let closed = false;
	const closeQuiet = () => {
		if (closed) return;
		closed = true;
		try {
			fs.closeSync(fd);
		} catch {}
	};
	try {
		while (true) {
			opts.signal?.throwIfAborted();
			const res = await channel.call<A2AArtifactReadResponse>(
				"a2a.artifact_read",
				{ artifactId: part.artifactId, offset: received, length: A2A_ARTIFACT_CHUNK_BYTES },
				opts.signal,
			);
			if (!res || typeof res.dataBase64 !== "string" || res.offset !== received) {
				throw new PeerError("bad_request", "malformed a2a.artifact_read chunk response");
			}
			if (res.totalBytes !== part.bytes || (res.sha256 && res.sha256.toLowerCase() !== expectedSha)) {
				throw new PeerError("bad_request", `artifact "${part.name}" metadata mismatch during pull`);
			}
			if (res.dataBase64.length > Math.ceil((MAX_A2A_ARTIFACT_CHUNK_BYTES * 4) / 3) + 16) {
				throw new PeerError("bad_request", "a2a.artifact_read chunk exceeds maximum size");
			}
			const chunk = Buffer.from(res.dataBase64, "base64");
			if (received + chunk.length > part.bytes || received + chunk.length > maxBytes) {
				throw new PeerError("bad_request", `artifact "${part.name}" exceeded declared size`);
			}
			if (chunk.length > 0) {
				fs.writeSync(fd, chunk, 0, chunk.length, received);
				hash.update(chunk);
				received += chunk.length;
				if (headLen < 64) {
					const slice = chunk.subarray(0, 64 - headLen);
					headChunks.push(slice);
					headLen += slice.length;
				}
			}
			if (res.eof || received >= part.bytes) break;
			if (chunk.length === 0) {
				throw new PeerError("bad_request", `artifact "${part.name}" transfer stalled (empty non-EOF chunk)`);
			}
		}
		closeQuiet();
		if (received !== part.bytes) {
			throw new PeerError("bad_request", `artifact "${part.name}" truncated (${received}/${part.bytes} bytes)`);
		}
		const actualSha = hash.digest("hex");
		if (actualSha !== expectedSha) {
			throw new PeerError("bad_request", `artifact "${part.name}" sha256 mismatch`);
		}
		return store.stageFromTempFile(tmp, {
			...(opts.preserveId ? { id: part.artifactId } : {}),
			name: part.name,
			mediaType: part.mediaType,
			head: Buffer.concat(headChunks).subarray(0, 64),
			bytes: received,
			sha256: actualSha,
			scope: opts.scope,
		});
	} catch (err) {
		closeQuiet();
		try {
			fs.unlinkSync(tmp);
		} catch {}
		throw err;
	}
}
