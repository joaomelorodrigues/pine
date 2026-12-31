// Native P2P agent directory aggregating opted-in A2A v1.0 AgentCards (#664)
// across paired peers and active shared rooms, plus opt-in local cloning (#663)
// over Ed25519 WebRTC PeerChannel (`a2a.bundle`).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	type A2AAgentCard,
	type A2ABundleResponse,
	type A2AMessage,
	type A2ASendConfiguration,
	type A2ASendRequest,
	type A2ASendResponse,
	cardIsExportable,
	MAX_A2A_BUNDLE_BYTES,
} from "./a2a-webrtc.ts";
import {
	type BundleProvenance,
	importAgentBundle,
	type ImportAgentOptions,
	type ImportAgentResult,
} from "./agent-bundle.ts";
import type { PineConfig } from "./config.ts";
import { shareRoleCanChat } from "./live-links.ts";
import { PeerError } from "./peer-protocol.ts";
import type { PeerManager } from "./peers.ts";
import type { RemoteShareManager } from "./remote-shares.ts";
import { errText } from "./util.ts";
import { extractZipToDir } from "./zip.ts";

export type P2PSourceKind = "peer" | "share";

export interface P2PCatalogEntry {
	sourceKind: P2PSourceKind;
	sourceId: string;
	sourceName: string;
	hostName: string;
	peerId: string;
	online: boolean;
	canInvoke: boolean;
	agentId: string;
	card: A2AAgentCard;
	exportable: boolean;
}

export interface P2PCatalogSource {
	kind: P2PSourceKind;
	id: string;
	name: string;
	hostName: string;
	peerId: string;
	online: boolean;
	canInvoke: boolean;
	refreshedAt?: number;
	error?: string;
	entries: P2PCatalogEntry[];
}

export interface P2PCatalogSnapshot {
	sources: P2PCatalogSource[];
	entries: P2PCatalogEntry[];
}

export interface P2PInvokeOptions {
	sourceKind: P2PSourceKind;
	sourceId: string;
	agentId: string;
	prompt?: string;
	message?: A2AMessage;
	configuration?: A2ASendConfiguration;
	signal?: AbortSignal;
}

export interface P2PCloneOptions {
	sourceKind: P2PSourceKind;
	sourceId: string;
	agentId: string;
	id?: string;
	dryRun?: boolean;
	env?: Record<string, string>;
	signal?: AbortSignal;
}

export interface P2PCloneResult extends ImportAgentResult {
	sourceKind: P2PSourceKind;
	sourceId: string;
	remoteAgent: string;
	sha256: string;
	bytes: number;
}

export interface P2PImportRunner {
	importAgent(source: string, opts?: ImportAgentOptions): Promise<ImportAgentResult>;
}

function buildEntries(source: Omit<P2PCatalogSource, "entries">, cards: readonly A2AAgentCard[]): P2PCatalogEntry[] {
	return cards.map((card) => ({
		sourceKind: source.kind,
		sourceId: source.id,
		sourceName: source.name,
		hostName: source.hostName,
		peerId: source.peerId,
		online: source.online,
		canInvoke: source.canInvoke,
		agentId: card.name,
		card,
		exportable: cardIsExportable(card),
	}));
}

/** Return the current cached P2P directory across paired peers and active shared rooms (non-blocking). */
export function listP2PCatalogs(peers?: PeerManager, remoteShares?: RemoteShareManager): P2PCatalogSnapshot {
	const sources: P2PCatalogSource[] = [];
	const entries: P2PCatalogEntry[] = [];

	if (peers) {
		for (const peer of peers.list()) {
			const cached = peers.cachedA2ACards(peer.name);
			const base: Omit<P2PCatalogSource, "entries"> = {
				kind: "peer",
				id: peer.name,
				name: peer.name,
				hostName: peer.name,
				peerId: peer.peerId,
				online: peer.online,
				canInvoke: true,
				...(cached ? { refreshedAt: cached.refreshedAt } : {}),
			};
			const sourceEntries = buildEntries(base, cached?.cards ?? []);
			sources.push({ ...base, entries: sourceEntries });
			entries.push(...sourceEntries);
		}
	}

	if (remoteShares) {
		for (const share of remoteShares.list()) {
			if (share.revoked) continue;
			const cached = remoteShares.cachedA2ACards(share.id);
			const base: Omit<P2PCatalogSource, "entries"> = {
				kind: "share",
				id: share.id,
				name: `${share.hostName} · ${share.title}`,
				hostName: share.hostName,
				peerId: share.hostPeerId,
				online: share.online,
				canInvoke: shareRoleCanChat(share.role),
				...(cached ? { refreshedAt: cached.refreshedAt } : {}),
			};
			const sourceEntries = buildEntries(base, cached?.cards ?? []);
			sources.push({ ...base, entries: sourceEntries });
			entries.push(...sourceEntries);
		}
	}

	return { sources, entries };
}

/**
 * Refresh A2A v1.0 AgentCards from paired peers and active shared rooms in parallel.
 * Errors on an individual offline/older peer are captured on that source rather than failing the whole refresh.
 */
export async function refreshP2PCatalogs(
	peers?: PeerManager,
	remoteShares?: RemoteShareManager,
	filter?: { sourceKind?: P2PSourceKind; sourceId?: string },
	signal?: AbortSignal,
): Promise<P2PCatalogSnapshot> {
	const errors = new Map<string, string>();
	const jobs: Promise<void>[] = [];

	if (peers && (!filter?.sourceKind || filter.sourceKind === "peer")) {
		for (const peer of peers.list()) {
			if (filter?.sourceId && filter.sourceId !== peer.name) continue;
			if (!peer.online && !filter?.sourceId) continue;
			jobs.push(
				peers.a2aCards(peer.name, undefined, signal).then(
					() => {},
					(err) => {
						errors.set(`peer:${peer.name}`, errText(err));
					},
				),
			);
		}
	}

	if (remoteShares && (!filter?.sourceKind || filter.sourceKind === "share")) {
		for (const share of remoteShares.list()) {
			if (share.revoked) continue;
			if (filter?.sourceId && filter.sourceId !== share.id) continue;
			if (!share.online && !filter?.sourceId) continue;
			jobs.push(
				remoteShares.a2aCards(share.id, undefined, signal).then(
					() => {},
					(err) => {
						errors.set(`share:${share.id}`, errText(err));
					},
				),
			);
		}
	}

	await Promise.all(jobs);
	const snap = listP2PCatalogs(peers, remoteShares);
	for (const source of snap.sources) {
		const err = errors.get(`${source.kind}:${source.id}`);
		if (err) source.error = err;
	}
	return snap;
}

/** Invoke a remote opt-in A2A v1.0 agent on a paired peer or shared room over PeerChannel. */
export async function invokeP2PCatalogAgent(
	peers: PeerManager | undefined,
	remoteShares: RemoteShareManager | undefined,
	opts: P2PInvokeOptions,
): Promise<A2ASendResponse> {
	const agentId = opts.agentId.trim();
	if (!agentId) throw new PeerError("bad_request", "agentId is required");
	let message = opts.message;
	if (!message) {
		const prompt = typeof opts.prompt === "string" ? opts.prompt.trim() : "";
		if (!prompt) throw new PeerError("bad_request", "prompt or message is required");
		message = {
			messageId: crypto.randomUUID(),
			role: "ROLE_USER",
			parts: [{ text: prompt }],
		};
	}
	const req: A2ASendRequest = {
		agent: agentId,
		message,
		...(opts.configuration ? { configuration: opts.configuration } : {}),
	};
	if (opts.sourceKind === "peer") {
		if (!peers) throw new PeerError("offline", "peers unavailable");
		return await peers.a2aSend(opts.sourceId, req, opts.signal);
	}
	if (!remoteShares) throw new PeerError("offline", "remote shares unavailable");
	return await remoteShares.a2aSend(opts.sourceId, req, opts.signal);
}

/** Validate and unpack a received `A2ABundleResponse` into a fresh temp directory with strict security checks. */
export function unpackVerifiedP2PBundle(bundle: A2ABundleResponse, tempPrefix = "pine-p2p-clone-"): {
	tempDir: string;
	rootDir: string;
	bytes: number;
	sha256: string;
} {
	if (!bundle || typeof bundle !== "object") {
		throw new PeerError("bad_request", "invalid P2P bundle response");
	}
	if (typeof bundle.zipBase64 !== "string" || !bundle.zipBase64) {
		throw new PeerError("bad_request", "P2P bundle response is missing zipBase64");
	}
	// Guard base64 length before allocating the decoded buffer.
	const maxB64Len = Math.ceil((MAX_A2A_BUNDLE_BYTES * 4) / 3) + 64;
	if (bundle.zipBase64.length > maxB64Len) {
		throw new PeerError("bad_request", `P2P bundle exceeds ${MAX_A2A_BUNDLE_BYTES} byte limit`);
	}
	const zipBuf = Buffer.from(bundle.zipBase64, "base64");
	if (zipBuf.length === 0 || zipBuf.length > MAX_A2A_BUNDLE_BYTES) {
		throw new PeerError("bad_request", `P2P bundle exceeds ${MAX_A2A_BUNDLE_BYTES} byte limit`);
	}
	const actualSha = crypto.createHash("sha256").update(zipBuf).digest("hex");
	if (typeof bundle.sha256 === "string" && bundle.sha256.trim() && bundle.sha256.trim().toLowerCase() !== actualSha) {
		throw new PeerError("bad_request", "P2P bundle SHA-256 verification failed");
	}

	const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix)));
	try {
		const extracted = extractZipToDir(zipBuf, path.join(tempDir, "bundle"), {
			maxArchiveBytes: MAX_A2A_BUNDLE_BYTES,
		});
		return { tempDir, rootDir: extracted.rootDir, bytes: zipBuf.length, sha256: actualSha };
	} catch (err) {
		fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
		throw new PeerError("bad_request", errText(err));
	}
}

/**
 * Clone an opt-in (`a2a.exportable: true`) remote agent locally over PeerChannel (`a2a.bundle`),
 * running the full #663 import pipeline (dry-run preview, secret scan, automations imported disabled,
 * provenance recorded in `origin.json` + `origin-base/`).
 */
export async function cloneP2PCatalogAgent(
	cfg: PineConfig,
	peers: PeerManager | undefined,
	remoteShares: RemoteShareManager | undefined,
	runner: P2PImportRunner | undefined,
	opts: P2PCloneOptions,
): Promise<P2PCloneResult> {
	const agentId = opts.agentId.trim();
	if (!agentId) throw new PeerError("bad_request", "agentId is required");

	let bundle: A2ABundleResponse;
	let peerId = "";
	if (opts.sourceKind === "peer") {
		if (!peers) throw new PeerError("offline", "peers unavailable");
		const rec = peers.get(opts.sourceId);
		peerId = rec?.peerId || opts.sourceId;
		bundle = await peers.a2aBundle(opts.sourceId, agentId, opts.signal);
	} else {
		if (!remoteShares) throw new PeerError("offline", "remote shares unavailable");
		const share = remoteShares.get(opts.sourceId);
		peerId = share?.hostPeerId || opts.sourceId;
		bundle = await remoteShares.a2aBundle(opts.sourceId, agentId, opts.signal);
	}

	const unpacked = unpackVerifiedP2PBundle(bundle);
	try {
		const provenance: BundleProvenance = {
			catalog: `p2p:${opts.sourceKind}:${opts.sourceId}`,
			source: `pine-p2p://${encodeURIComponent(peerId)}/${encodeURIComponent(agentId)}`,
			plugin: agentId,
			kind: "agent",
			...(bundle.version ? { version: bundle.version } : {}),
			commit: unpacked.sha256.slice(0, 12),
			importedAt: new Date().toISOString(),
		};
		const importOpts: ImportAgentOptions = {
			...(opts.id ? { id: opts.id } : {}),
			dryRun: opts.dryRun === true,
			...(!opts.dryRun && opts.env ? { env: opts.env } : {}),
			provenance,
		};
		const result = runner
			? await runner.importAgent(unpacked.rootDir, importOpts)
			: await importAgentBundle(cfg, unpacked.rootDir, importOpts);
		return {
			...result,
			sourceKind: opts.sourceKind,
			sourceId: opts.sourceId,
			remoteAgent: agentId,
			sha256: unpacked.sha256,
			bytes: unpacked.bytes,
		};
	} finally {
		fs.rmSync(unpacked.tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	}
}
