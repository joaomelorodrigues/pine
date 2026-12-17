// On-demand neural voice pack catalog, SHA-256-verified HTTPS downloader, and bounded disk
// storage manager for the desktop app (ADR 0012).
//
// - Zero weights are shipped in the Electron bundle; every pack downloads only on explicit request.
// - URLs and SHA-256 digests live solely in this main-process catalog (never supplied by renderer).
// - Total installed footprint is bounded to MAX_VOICE_STORAGE_BYTES (300 MB) in <userData>/voices/.
// - Extraction skips `espeak-ng-data/` (keeps GPL data off-disk) and rejects path traversal,
//   symlinks, and oversized payloads before atomically swapping into place.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { VoiceModelInfo, VoiceModelsState, VoiceModelStatus } from "../src/bridge.ts";
import { extractTarBz2SafelyInProcess } from "./tar-bz2.ts";

export const SYSTEM_VOICE_ID = "system";
export const MAX_VOICE_STORAGE_BYTES = 300 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 450 * 1024 * 1024;
const READY_MARKER = ".ready";
const ACTIVE_FILE = "active.json";
const RELEASE_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models";

export interface VoiceArtifact {
	readonly url: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly isTarBz2: boolean;
	readonly targetFileName?: string;
}

export interface VoicePackSpec {
	readonly id: string;
	readonly name: string;
	readonly engine: "supertonic" | "piper";
	readonly languages: readonly string[];
	readonly sizeBytes: number;
	readonly estimatedDiskBytes: number;
	readonly license: string;
	readonly licenseNote?: string;
	readonly artifacts: readonly VoiceArtifact[];
	readonly requiredFiles: readonly string[];
	readonly modelFile?: string;
	readonly lexiconFile?: string;
	readonly speakerId: number;
	readonly numSteps: number;
	readonly speed: number;
}

export const VOICE_MODEL_CATALOG: readonly VoicePackSpec[] = [
	{
		id: "supertonic-2",
		name: "Supertonic 2 (Multilingual)",
		engine: "supertonic",
		languages: ["fr", "en", "es", "pt", "ko"],
		sizeBytes: 84_692_981,
		estimatedDiskBytes: 100_000_000,
		license: "OpenRAIL-M",
		licenseNote: "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
		artifacts: [
			{
				url: `${RELEASE_BASE}/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2`,
				sha256: "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259",
				sizeBytes: 84_692_981,
				isTarBz2: true,
			},
		],
		requiredFiles: [
			"duration_predictor.int8.onnx",
			"text_encoder.int8.onnx",
			"vector_estimator.int8.onnx",
			"vocoder.int8.onnx",
			"tts.json",
			"unicode_indexer.bin",
			"voice.bin",
		],
		speakerId: 0,
		numSteps: 5,
		speed: 1.05,
	},
	{
		id: "supertonic-3",
		name: "Supertonic 3 (31 languages)",
		engine: "supertonic",
		languages: [
			"en", "fr", "de", "it", "es", "pt", "nl", "ja", "ko", "ar", "bg", "cs", "da", "el",
			"et", "fi", "hi", "hr", "hu", "id", "lt", "lv", "pl", "ro", "ru", "sk", "sl", "sv",
			"tr", "uk", "vi",
		],
		sizeBytes: 128_774_318,
		estimatedDiskBytes: 155_000_000,
		license: "OpenRAIL-M",
		licenseNote: "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
		artifacts: [
			{
				url: `${RELEASE_BASE}/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2`,
				sha256: "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427",
				sizeBytes: 128_774_318,
				isTarBz2: true,
			},
		],
		requiredFiles: [
			"duration_predictor.int8.onnx",
			"text_encoder.int8.onnx",
			"vector_estimator.int8.onnx",
			"vocoder.int8.onnx",
			"tts.json",
			"unicode_indexer.bin",
			"voice.bin",
		],
		speakerId: 0,
		numSteps: 5,
		speed: 1.05,
	},
	{
		id: "piper-fr-siwis",
		name: "Piper Français (Siwis)",
		engine: "piper",
		languages: ["fr"],
		sizeBytes: 20_914_888,
		estimatedDiskBytes: 22_000_000,
		license: "CC-BY 4.0",
		artifacts: [
			{
				url: `${RELEASE_BASE}/vits-piper-fr_FR-siwis-medium-int8.tar.bz2`,
				sha256: "3909cff9b3cfd4820c66aa13bf554315c82e34899c161f0b446ece372bc4b5ec",
				sizeBytes: 20_914_888,
				isTarBz2: true,
			},
		],
		requiredFiles: ["fr_FR-siwis-medium.onnx", "tokens.txt"],
		modelFile: "fr_FR-siwis-medium.onnx",
		speakerId: 0,
		numSteps: 5,
		speed: 1.0,
	},
	{
		id: "piper-en-lessac",
		name: "Piper English (Lessac)",
		engine: "piper",
		languages: ["en"],
		sizeBytes: 20_969_179 + 6_305_773,
		estimatedDiskBytes: 28_000_000,
		license: "Permissive",
		artifacts: [
			{
				url: `${RELEASE_BASE}/vits-piper-en_US-lessac-medium-int8.tar.bz2`,
				sha256: "f1c6d0295cf16087b05f80fdca5b44daca5cd78e2c425d419a42ba34929805f9",
				sizeBytes: 20_969_179,
				isTarBz2: true,
			},
			{
				url: `${RELEASE_BASE}/lexicon-en-us.txt`,
				sha256: "8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
				sizeBytes: 6_305_773,
				isTarBz2: false,
				targetFileName: "lexicon-en-us.txt",
			},
		],
		requiredFiles: ["en_US-lessac-medium.onnx", "tokens.txt", "lexicon-en-us.txt"],
		modelFile: "en_US-lessac-medium.onnx",
		lexiconFile: "lexicon-en-us.txt",
		speakerId: 0,
		numSteps: 5,
		speed: 1.0,
	},
];

export function packSupportsLanguage(pack: VoicePackSpec, langTag?: string): boolean {
	if (!langTag || !langTag.trim()) return true;
	const base = langTag.trim().toLowerCase().split(/[-_]/)[0];
	return pack.languages.includes(base);
}

const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

interface DownloadState {
	progress: number;
	error?: string;
	active: boolean;
}

interface ActiveJob {
	cancelled: boolean;
	controller?: AbortController;
}

class CancelledError extends Error {
	constructor() {
		super("cancelled");
	}
}

function directorySize(dir: string): number {
	let sum = 0;
	const stack = [dir];
	while (stack.length > 0) {
		const cur = stack.pop()!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(cur, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = path.join(cur, entry.name);
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) stack.push(full);
			else if (entry.isFile()) {
				try {
					sum += fs.statSync(full).size;
				} catch {
					// Ignore races during cleanup.
				}
			}
		}
	}
	return sum;
}

/** Verify an extracted staging tree contains no symlinks, no path escape, and stays under MAX_UNPACKED_BYTES. */
function verifyExtractedTree(root: string): number {
	const rootReal = fs.realpathSync(root);
	const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
	let total = 0;
	const stack = [rootReal];
	while (stack.length > 0) {
		const cur = stack.pop()!;
		for (const name of fs.readdirSync(cur)) {
			const full = path.join(cur, name);
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink()) {
				fs.rmSync(full, { force: true });
				throw new Error("Voice archive contained a symbolic link.");
			}
			const resolved = path.resolve(full);
			if (!resolved.startsWith(prefix)) {
				throw new Error("Archive path escaped destination directory.");
			}
			if (st.isDirectory()) {
				stack.push(full);
			} else if (st.isFile()) {
				total += st.size;
				if (total > MAX_UNPACKED_BYTES) {
					throw new Error("Voice pack exceeded maximum unpacked size.");
				}
			} else {
				fs.rmSync(full, { force: true });
				throw new Error("Voice archive contained an unsupported file type.");
			}
		}
	}
	return total;
}

export class VoiceModelManager {
	private readonly rootDir: string;
	private readonly onChange?: (state: VoiceModelsState) => void;
	private readonly onActiveChanged?: (id: string) => void;
	private readonly onBeforeDelete?: (id: string) => void | Promise<void>;
	private readonly states = new Map<string, DownloadState>();
	private readonly jobs = new Map<string, ActiveJob>();
	private activeVoiceId: string;
	private queue: Promise<void> = Promise.resolve();

	constructor(
		rootDir: string,
		callbacks?: {
			onChange?: (state: VoiceModelsState) => void;
			onActiveChanged?: (id: string) => void;
			onBeforeDelete?: (id: string) => void | Promise<void>;
		},
	) {
		this.rootDir = path.resolve(rootDir);
		this.onChange = callbacks?.onChange;
		this.onActiveChanged = callbacks?.onActiveChanged;
		this.onBeforeDelete = callbacks?.onBeforeDelete;
		this.pruneStaleTempFiles();
		this.activeVoiceId = this.loadInitialActiveId();
	}

	activeId(): string {
		return this.activeVoiceId;
	}

	findPack(id: string): VoicePackSpec | undefined {
		return VOICE_MODEL_CATALOG.find((p) => p.id === id);
	}

	installedDir(id: string): string | undefined {
		const spec = this.findPack(id);
		if (!spec) return undefined;
		const dir = path.join(this.rootDir, spec.id);
		return this.isInstalled(spec, dir) ? dir : undefined;
	}

	installedPacks(): VoicePackSpec[] {
		return VOICE_MODEL_CATALOG.filter((p) => this.installedDir(p.id) !== undefined);
	}

	status(): VoiceModelsState {
		const active = this.activeVoiceId;
		let totalBytes = 0;
		const models: VoiceModelInfo[] = [];
		for (const spec of VOICE_MODEL_CATALOG) {
			const dir = path.join(this.rootDir, spec.id);
			const installed = this.isInstalled(spec, dir);
			const installedBytes = installed ? directorySize(dir) : 0;
			totalBytes += installedBytes;
			const dl = this.states.get(spec.id);
			const status: VoiceModelStatus = dl?.active
				? "downloading"
				: installed
					? "installed"
					: dl?.error
						? "error"
						: "not_installed";
			const info: VoiceModelInfo = {
				id: spec.id,
				name: spec.name,
				engine: spec.engine,
				languages: [...spec.languages],
				sizeBytes: spec.sizeBytes,
				installedBytes,
				license: spec.license,
				status,
				...(spec.licenseNote ? { licenseNote: spec.licenseNote } : {}),
				...(status === "downloading" ? { progress: dl?.progress ?? 0 } : {}),
				...(status === "error" && dl?.error ? { error: dl.error } : {}),
			};
			models.push(info);
		}
		return {
			active,
			totalBytes,
			maxBytes: MAX_VOICE_STORAGE_BYTES,
			models,
		};
	}

	select(rawId: string): VoiceModelsState {
		const clean = rawId.trim();
		if (!clean || clean === SYSTEM_VOICE_ID) {
			this.setActive(SYSTEM_VOICE_ID);
			return this.emitStatus();
		}
		const spec = this.findPack(clean);
		if (!spec) throw new Error(`Unknown voice pack: ${clean}`);
		if (!this.installedDir(spec.id)) {
			throw new Error(`Voice pack ${spec.name} is not downloaded yet.`);
		}
		this.setActive(spec.id);
		return this.emitStatus();
	}

	startDownload(rawId: string): VoiceModelsState {
		const spec = this.findPack(rawId.trim());
		if (!spec) throw new Error(`Unknown voice pack: ${rawId}`);
		if (this.installedDir(spec.id)) {
			this.states.delete(spec.id);
			return this.emitStatus();
		}
		if (this.states.get(spec.id)?.active) return this.status();

		const currentTotal = this.installedTotalBytes() + this.reservedDownloadBytes();
		if (currentTotal + spec.estimatedDiskBytes > MAX_VOICE_STORAGE_BYTES) {
			const limitMb = Math.round(MAX_VOICE_STORAGE_BYTES / (1024 * 1024));
			const err = `Voice storage cap (${limitMb} MB) reached. Delete another installed voice first.`;
			this.states.set(spec.id, { progress: 0, error: err, active: false });
			return this.emitStatus();
		}

		const job: ActiveJob = { cancelled: false };
		this.jobs.set(spec.id, job);
		this.states.set(spec.id, { progress: 0, active: true });
		const initial = this.emitStatus();
		// Serialize downloads one at a time so storage quota checks stay exact.
		this.queue = this.queue.then(() => this.runDownload(spec, job)).catch(() => {});
		return initial;
	}

	cancelDownload(rawId: string): VoiceModelsState {
		const clean = rawId.trim();
		const job = this.jobs.get(clean);
		if (job) {
			job.cancelled = true;
			try {
				job.controller?.abort();
			} catch {
				// Already aborted.
			}
		}
		if (this.states.get(clean)?.active) {
			this.states.delete(clean);
		}
		return this.emitStatus();
	}

	deletePack(rawId: string): Promise<VoiceModelsState> {
		const spec = this.findPack(rawId.trim());
		if (!spec) return Promise.reject(new Error(`Unknown voice pack: ${rawId}`));
		this.cancelDownload(spec.id);
		this.states.delete(spec.id);
		if (this.activeVoiceId === spec.id) {
			this.setActive(SYSTEM_VOICE_ID);
		}
		// Serialize deletion behind any aborting download/extraction so open file handles close
		// before removing directories (critical on Windows).
		const run = this.queue.then(async () => {
			await this.onBeforeDelete?.(spec.id);
			fs.rmSync(path.join(this.rootDir, spec.id), RM_OPTS);
			if (fs.existsSync(this.rootDir)) {
				try {
					for (const name of fs.readdirSync(this.rootDir)) {
						if (name === `${spec.id}.staging` || name.startsWith(`${spec.id}.staging-`)) {
							fs.rmSync(path.join(this.rootDir, name), RM_OPTS);
						}
					}
				} catch {
					// Best-effort staging cleanup.
				}
			}
			return this.emitStatus();
		});
		this.queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	shutdown(): void {
		for (const id of [...this.jobs.keys()]) {
			const job = this.jobs.get(id);
			if (!job) continue;
			job.cancelled = true;
			try {
				job.controller?.abort();
			} catch {
				// Already aborted.
			}
		}
		this.jobs.clear();
	}

	private async runDownload(spec: VoicePackSpec, job: ActiveJob): Promise<void> {
		const staging = path.join(this.rootDir, `${spec.id}.staging-${randomUUID()}`);
		const target = path.join(this.rootDir, spec.id);
		const totalDownloadBytes = Math.max(1, spec.artifacts.reduce((sum, a) => sum + a.sizeBytes, 0));
		let completedBytes = 0;
		let lastEmitAt = 0;

		const isOwned = () => this.jobs.get(spec.id) === job;

		const reportProgress = (fraction: number, force = false) => {
			if (job.cancelled || !isOwned()) return;
			const now = Date.now();
			if (!force && now - lastEmitAt < 180) return;
			lastEmitAt = now;
			const clamped = Math.max(0, Math.min(0.99, fraction));
			this.states.set(spec.id, { progress: clamped, active: true });
			this.emitStatus();
		};

		try {
			if (job.cancelled || !isOwned()) throw new CancelledError();
			// Re-check quota right before starting (in case another queued download just finished).
			if (this.installedTotalBytes() + spec.estimatedDiskBytes > MAX_VOICE_STORAGE_BYTES) {
				const limitMb = Math.round(MAX_VOICE_STORAGE_BYTES / (1024 * 1024));
				throw new Error(`Voice storage cap (${limitMb} MB) reached. Delete another installed voice first.`);
			}

			fs.mkdirSync(this.rootDir, { recursive: true });
			fs.rmSync(staging, { recursive: true, force: true });
			fs.mkdirSync(staging, { recursive: true });

			for (const artifact of spec.artifacts) {
				if (job.cancelled) throw new CancelledError();
				const partFile = path.join(staging, "download.part");
				const digest = await this.downloadAndHash(artifact, partFile, job, (downloaded) => {
					const frac = ((completedBytes + downloaded) / totalDownloadBytes) * 0.9;
					reportProgress(frac);
				});
				if (job.cancelled) throw new CancelledError();
				if (digest.toLowerCase() !== artifact.sha256.toLowerCase()) {
					throw new Error(`SHA-256 verification failed for ${spec.name}.`);
				}
				completedBytes += artifact.sizeBytes;

				if (artifact.isTarBz2) {
					reportProgress(0.92, true);
					await extractTarBz2SafelyInProcess(partFile, {
						destDir: staging,
						allowedFiles: spec.requiredFiles,
						maxUnpackedBytes: MAX_UNPACKED_BYTES,
						shouldCancel: () => job.cancelled || !isOwned(),
					});
					fs.rmSync(partFile, { force: true });
				} else {
					const destName = artifact.targetFileName;
					if (!destName || destName.includes("/") || destName.includes("\\") || destName.includes("..")) {
						throw new Error("Missing or unsafe target file name for artifact.");
					}
					fs.renameSync(partFile, path.join(staging, destName));
				}
			}

			if (job.cancelled || !isOwned()) throw new CancelledError();
			reportProgress(0.98, true);
			const unpackedBytes = verifyExtractedTree(staging);

			for (const rel of spec.requiredFiles) {
				const f = path.join(staging, rel);
				const st = fs.existsSync(f) ? fs.lstatSync(f) : undefined;
				if (!st || !st.isFile() || st.size <= 0) {
					throw new Error(`Incomplete voice pack: missing ${rel}.`);
				}
			}
			fs.writeFileSync(path.join(staging, READY_MARKER), "ok\n", "utf8");

			if (job.cancelled || !isOwned()) throw new CancelledError();
			// Enforce the 300 MB storage cap against the actual unpacked footprint before committing.
			if (this.installedTotalBytes() + unpackedBytes > MAX_VOICE_STORAGE_BYTES) {
				const limitMb = Math.round(MAX_VOICE_STORAGE_BYTES / (1024 * 1024));
				throw new Error(`Voice storage cap (${limitMb} MB) reached. Delete another installed voice first.`);
			}
			fs.rmSync(target, RM_OPTS);
			fs.renameSync(staging, target);

			if (isOwned()) {
				this.states.delete(spec.id);
				if (this.activeVoiceId === SYSTEM_VOICE_ID) {
					this.setActive(spec.id);
				}
				this.emitStatus();
			}
		} catch (e) {
			fs.rmSync(staging, RM_OPTS);
			if (isOwned()) {
				if (job.cancelled || e instanceof CancelledError || (e instanceof Error && e.message === "cancelled")) {
					this.states.delete(spec.id);
				} else {
					const msg = e instanceof Error && e.message.trim() ? e.message.trim() : "Download failed.";
					this.states.set(spec.id, { progress: 0, error: msg, active: false });
				}
				this.emitStatus();
			}
		} finally {
			if (this.jobs.get(spec.id) === job) this.jobs.delete(spec.id);
		}
	}

	private async downloadAndHash(
		artifact: VoiceArtifact,
		dest: string,
		job: ActiveJob,
		onBytes: (downloaded: number) => void,
	): Promise<string> {
		if (!artifact.url.startsWith("https://")) {
			throw new Error("Only HTTPS downloads are allowed.");
		}
		const controller = new AbortController();
		job.controller = controller;
		const res = await fetch(artifact.url, { redirect: "follow", signal: controller.signal });
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new Error(`Download failed (HTTP ${res.status}).`);
		}
		if (!res.url.startsWith("https://")) {
			await res.body?.cancel().catch(() => {});
			throw new Error("Download redirected to a non-HTTPS address.");
		}
		const body = res.body;
		if (!body) throw new Error("Download returned an empty response.");

		const hash = createHash("sha256");
		const out = fs.createWriteStream(dest, { mode: 0o600 });
		let writeErr: Error | undefined;
		out.on("error", (err) => {
			writeErr = err;
		});
		let total = 0;

		const writeChunk = (chunk: Uint8Array) =>
			new Promise<void>((resolve, reject) => {
				if (writeErr) return reject(writeErr);
				if (out.write(chunk)) return resolve();
				const onDrain = () => {
					out.off("error", onErr);
					resolve();
				};
				const onErr = (err: Error) => {
					out.off("drain", onDrain);
					reject(err);
				};
				out.once("drain", onDrain);
				out.once("error", onErr);
			});

		try {
			const reader = body.getReader();
			while (true) {
				if (job.cancelled) throw new CancelledError();
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				total += value.byteLength;
				if (total > MAX_DOWNLOAD_BYTES) {
					throw new Error("Voice pack exceeded maximum download size.");
				}
				hash.update(value);
				await writeChunk(value);
				onBytes(total);
			}
			await new Promise<void>((resolve, reject) => {
				out.end((err?: Error | null) => (err ? reject(err) : resolve()));
			});
		} catch (e) {
			out.destroy();
			throw e;
		} finally {
			job.controller = undefined;
		}
		return hash.digest("hex");
	}

	private loadInitialActiveId(): string {
		try {
			const raw = JSON.parse(fs.readFileSync(path.join(this.rootDir, ACTIVE_FILE), "utf8")) as { active?: unknown };
			const saved = typeof raw?.active === "string" ? raw.active.trim() : "";
			if (!saved || saved === SYSTEM_VOICE_ID) return SYSTEM_VOICE_ID;
			const spec = this.findPack(saved);
			if (spec && this.isInstalled(spec, path.join(this.rootDir, spec.id))) return spec.id;
		} catch {
			// No saved selection yet or unreadable: default to System.
		}
		return SYSTEM_VOICE_ID;
	}

	private setActive(id: string): void {
		if (this.activeVoiceId === id) return;
		this.activeVoiceId = id;
		try {
			fs.mkdirSync(this.rootDir, { recursive: true });
			const file = path.join(this.rootDir, ACTIVE_FILE);
			const tmp = `${file}.tmp`;
			fs.writeFileSync(tmp, `${JSON.stringify({ active: id })}\n`, { encoding: "utf8", mode: 0o600 });
			fs.renameSync(tmp, file);
		} catch {
			// Best-effort persistence; activeVoiceId stays updated in memory.
		}
		this.onActiveChanged?.(id);
	}

	private emitStatus(): VoiceModelsState {
		const state = this.status();
		this.onChange?.(state);
		return state;
	}

	private isInstalled(spec: VoicePackSpec, dir: string): boolean {
		try {
			if (!fs.statSync(dir).isDirectory()) return false;
			if (!fs.statSync(path.join(dir, READY_MARKER)).isFile()) return false;
			return spec.requiredFiles.every((rel) => {
				const st = fs.lstatSync(path.join(dir, rel));
				return st.isFile() && st.size > 0;
			});
		} catch {
			return false;
		}
	}

	private installedTotalBytes(): number {
		let total = 0;
		for (const spec of VOICE_MODEL_CATALOG) {
			const dir = path.join(this.rootDir, spec.id);
			if (this.isInstalled(spec, dir)) total += directorySize(dir);
		}
		return total;
	}

	private reservedDownloadBytes(): number {
		let total = 0;
		for (const spec of VOICE_MODEL_CATALOG) {
			if (this.states.get(spec.id)?.active) total += spec.estimatedDiskBytes;
		}
		return total;
	}

	private pruneStaleTempFiles(): void {
		if (!fs.existsSync(this.rootDir)) return;
		const validIds = new Set(VOICE_MODEL_CATALOG.map((p) => p.id));
		let entries: string[];
		try {
			entries = fs.readdirSync(this.rootDir);
		} catch {
			return;
		}
		for (const name of entries) {
			if (name === ACTIVE_FILE) continue;
			if (name === ".tmp" || name.includes(".staging") || name.endsWith(".tmp") || !validIds.has(name)) {
				fs.rmSync(path.join(this.rootDir, name), RM_OPTS);
			}
		}
	}
}
