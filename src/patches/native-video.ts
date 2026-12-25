// Internal pi patch extension: native video input support.
//
// Upstream pi (earendil-works/pi#3200) currently restricts `models.json` `input` to `["text", "image"]`
// and has no `VideoContent` block. Local VLM runtimes (oMLX Qwen3.5/3.6/3.8/4, llama.cpp multimodal)
// and Google Gemini already accept native video payloads directly.
//
// Pine records video capability on `model.compat.supportsVideo = true` (which pi's open compat schema
// preserves onto `ctx.model.compat`). This patch bridges the gap in two places:
//   1. `tool_result` on `read`: intercepts video files (magic-byte sniffed, using the session's own
//      sandboxed reader), replaces binary mojibake with a concise summary, and caches the encoded clip
//      keyed by `toolCallId`.
//   2. `before_provider_request`: injects native video parts (`video_url` for OpenAI-compatible APIs,
//      `inlineData` for Google Generative AI / Vertex) for both owner-attached `inbox/` videos and
//      `read`-loaded videos.
//
// Auto-no-op: as soon as upstream pi adds `"video"` to `model.input` (or a message already carries a
// native video part), this patch stands aside so there is never any clash or duplicate upload.

import fs from "node:fs";
import path from "node:path";
import { supportsNativeVideo } from "../models.ts";
import { isInside, realish, tilde } from "../security.ts";
import type { PatchContext } from "./index.ts";

/** Hard ceiling for a single native video payload (50 MiB, matching pine's file-read limit). */
export const MAX_NATIVE_VIDEO_BYTES = 50 * 1024 * 1024;
/** Max videos held in a session's in-memory cache (oldest evicted first). */
const MAX_CACHED_VIDEOS = 8;
/** Max aggregate raw video bytes held in a session's in-memory cache (150 MiB). */
const MAX_CACHED_BYTES = 150 * 1024 * 1024;

const VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i;
/** ISO BMFF `ftyp` brands that are images or audio-only, never video. */
const NON_VIDEO_FTYP_BRANDS = new Set(["avif", "avis", "heic", "heix", "hevc", "hevx", "mif1", "msf1", "M4A ", "M4B ", "M4P ", "f4a ", "f4b "]);
/** Pine's owner-attachment suffix on user prompts (`src/agents.ts`). */
const ATTACHED_FILES_RE = /\[files attached by your owner, saved in your workspace:\s*([^;\]]+)/g;

/**
 * Magic-byte sniffer for native video formats accepted by VLM runtimes (MP4, MOV, WebM, MKV, AVI, OGV).
 * Distinguishes ISO BMFF video containers from HEIF/AVIF images and M4A/M4B audio files.
 */
export function sniffVideo(head: Buffer, fileName?: string): string | null {
	if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
		const brand = head.toString("latin1", 8, 12);
		if (NON_VIDEO_FTYP_BRANDS.has(brand)) return null;
		if (brand === "qt  ") return "video/quicktime";
		return "video/mp4";
	}
	if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
		const ascii = head.toString("latin1").toLowerCase();
		if (ascii.includes("webm")) return "video/webm";
		if (ascii.includes("matroska")) return "video/x-matroska";
		return fileName && /\.mkv$/i.test(fileName) ? "video/x-matroska" : "video/webm";
	}
	if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "AVI ") {
		return "video/x-msvideo";
	}
	if (head.length >= 4 && head.toString("latin1", 0, 4) === "OggS" && fileName && /\.ogv$/i.test(fileName)) {
		return "video/ogg";
	}
	return null;
}

/** True once upstream pi natively declares `"video"` in `model.input`. */
function hasUpstreamPiVideo(model: { input?: readonly string[] } | undefined): boolean {
	return Array.isArray(model?.input) && model.input.includes("video");
}

function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function looksLikeVideoCandidate(filePath: string, text: string): boolean {
	return VIDEO_EXT_RE.test(filePath) || text.includes("\0") || text.includes("\uFFFD") || text.startsWith("RIFF");
}

interface EncodedVideo {
	displayPath: string;
	mimeType: string;
	base64: string;
	size: number;
}

function makeOpenAiVideoPart(v: EncodedVideo) {
	return {
		type: "video_url",
		video_url: {
			url: `data:${v.mimeType};base64,${v.base64}`,
		},
	};
}

function makeGeminiVideoPart(v: EncodedVideo) {
	return {
		inlineData: {
			mimeType: v.mimeType,
			data: v.base64,
		},
	};
}

function hasOpenAiVideoPart(content: unknown): boolean {
	if (!Array.isArray(content)) return false;
	return content.some((p: any) => p && typeof p === "object" && (p.type === "video_url" || p.type === "input_video" || p.type === "video"));
}

function hasGeminiVideoPart(parts: unknown): boolean {
	if (!Array.isArray(parts)) return false;
	return parts.some((p: any) => p && typeof p === "object" && typeof p.inlineData?.mimeType === "string" && p.inlineData.mimeType.startsWith("video/"));
}

function textOfOpenAiContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((p: any) => (p && typeof p === "object" && typeof p.text === "string" ? p.text : "")).join("\n");
}

function textOfGeminiParts(parts: unknown): string {
	if (!Array.isArray(parts)) return "";
	return parts.map((p: any) => (p && typeof p === "object" && typeof p.text === "string" ? p.text : "")).join("\n");
}

/** Extract `inbox/...` file paths listed in pine's owner-attachment note. */
function extractAttachedInboxPaths(text: string): string[] {
	const found: string[] = [];
	ATTACHED_FILES_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = ATTACHED_FILES_RE.exec(text)) !== null) {
		const rawList = match[1];
		for (const rawItem of rawList.split(",")) {
			const rel = rawItem.trim();
			if (!rel || !rel.startsWith("inbox/") || rel.includes("..") || rel.includes("\0")) continue;
			if (!found.includes(rel)) found.push(rel);
		}
	}
	return found;
}

class BoundedVideoCache {
	private map = new Map<string, EncodedVideo>();
	private totalBytes = 0;

	get(key: string): EncodedVideo | undefined {
		const hit = this.map.get(key);
		if (!hit) return undefined;
		// Refresh LRU order.
		this.map.delete(key);
		this.map.set(key, hit);
		return hit;
	}

	set(key: string, value: EncodedVideo): void {
		const existing = this.map.get(key);
		if (existing) {
			this.totalBytes -= existing.size;
			this.map.delete(key);
		}
		this.map.set(key, value);
		this.totalBytes += value.size;
		while (this.map.size > MAX_CACHED_VIDEOS || (this.totalBytes > MAX_CACHED_BYTES && this.map.size > 1)) {
			const oldestKey = this.map.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = this.map.get(oldestKey)!;
			this.totalBytes -= oldest.size;
			this.map.delete(oldestKey);
		}
	}
}

/**
 * Built-in pi patch extension adding native video support for models flagged with
 * `compat.supportsVideo: true` until upstream pi supports `"video"` natively.
 */
export function nativeVideoPatch(patchCtx: PatchContext) {
	return (pi: any) => {
		const videosByToolCallId = new BoundedVideoCache();
		const inboxCache = new BoundedVideoCache();
		const inboxRoot = realish(path.join(patchCtx.workspace, "inbox"));

		/** Load an owner-attached video strictly inside `<workspace>/inbox/`. */
		const loadAttachedInboxVideo = (relPath: string): EncodedVideo | undefined => {
			if (patchCtx.trust !== "owner") return undefined;
			const candidate = path.resolve(patchCtx.workspace, relPath);
			const resolved = realish(candidate);
			if (!isInside(inboxRoot, resolved)) return undefined;
			let stat: fs.Stats;
			try {
				stat = fs.statSync(resolved);
			} catch {
				return undefined;
			}
			if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_NATIVE_VIDEO_BYTES) return undefined;
			const cacheKey = `${resolved}:${stat.mtimeMs}:${stat.size}`;
			const cached = inboxCache.get(cacheKey);
			if (cached) return cached;

			let head: Buffer;
			try {
				const fd = fs.openSync(resolved, "r");
				try {
					head = Buffer.alloc(64);
					const n = fs.readSync(fd, head, 0, 64, 0);
					head = head.subarray(0, n);
				} finally {
					fs.closeSync(fd);
				}
			} catch {
				return undefined;
			}
			const mimeType = sniffVideo(head, resolved);
			if (!mimeType) return undefined;

			try {
				const bytes = fs.readFileSync(resolved);
				const encoded: EncodedVideo = { displayPath: relPath, mimeType, base64: bytes.toString("base64"), size: bytes.length };
				inboxCache.set(cacheKey, encoded);
				return encoded;
			} catch {
				return undefined;
			}
		};

		// 1. Intercept `read` results for video files (after pine's tool_call + sandbox already permitted the read).
		pi.on("tool_result", async (event: any, ctx: any) => {
			if (event.toolName !== "read" || event.isError) return undefined;
			if (hasUpstreamPiVideo(ctx?.model)) return undefined;
			const rawPath = typeof event.input?.path === "string" ? event.input.path.trim() : "";
			if (!rawPath) return undefined;
			if (!Array.isArray(event.content)) return undefined;
			// Already handled as an image by pi's read tool.
			if (event.content.some((c: any) => c?.type === "image")) return undefined;

			const firstText = event.content.find((c: any) => c?.type === "text" && typeof c.text === "string")?.text ?? "";
			if (!looksLikeVideoCandidate(rawPath, firstText)) return undefined;

			const resolvedPath = path.resolve(patchCtx.cwd, tilde(rawPath));
			const headRes = await patchCtx.readFile(resolvedPath, 64).catch(() => undefined);
			if (!headRes || headRes.bytes.length === 0) return undefined;

			const mimeType = sniffVideo(headRes.bytes, resolvedPath);
			if (!mimeType) return undefined;

			// Preserve any trailing reminder blocks added by earlier tool_result handlers (e.g. core's stepsReminder).
			const trailingBlocks = event.content.slice(1);
			const model = ctx?.model;
			const modelRef = model?.provider && model?.id ? `${model.provider}/${model.id}` : "current model";

			if (!supportsNativeVideo(model)) {
				const note = `Video ${rawPath} [${mimeType}]. Your current model (${modelRef}) does not support native video input.`;
				return {
					content: [{ type: "text" as const, text: note }, ...trailingBlocks],
					structuredContent: note,
				};
			}

			const fullRes = await patchCtx.readFile(resolvedPath, MAX_NATIVE_VIDEO_BYTES + 1).catch(() => undefined);
			if (!fullRes) return undefined;
			if (fullRes.truncated || fullRes.bytes.length > MAX_NATIVE_VIDEO_BYTES) {
				const note = `Video ${rawPath} [${mimeType}] exceeds the ${formatBytes(MAX_NATIVE_VIDEO_BYTES)} native video limit. Trim or compress it first (for example with ffmpeg).`;
				return {
					content: [{ type: "text" as const, text: note }, ...trailingBlocks],
					structuredContent: note,
				};
			}

			const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
			if (toolCallId) {
				videosByToolCallId.set(toolCallId, {
					displayPath: rawPath,
					mimeType,
					base64: fullRes.bytes.toString("base64"),
					size: fullRes.bytes.length,
				});
			}

			const note = `Video ${rawPath} [${mimeType}, ${formatBytes(fullRes.bytes.length)}] (attached as native video)`;
			return {
				content: [{ type: "text" as const, text: note }, ...trailingBlocks],
				structuredContent: note,
			};
		});

		// 2. Inject native video blocks into the outgoing provider request right before HTTP send.
		pi.on("before_provider_request", (event: any, ctx: any) => {
			const model = ctx?.model;
			if (!supportsNativeVideo(model) || hasUpstreamPiVideo(model)) return undefined;
			const payload = event?.payload;
			if (!payload || typeof payload !== "object") return undefined;

			// OpenAI Chat Completions (oMLX, llama.cpp, vLLM, OpenRouter, etc.)
			if (Array.isArray(payload.messages)) {
				const next = injectOpenAiMessages(payload.messages, model, loadAttachedInboxVideo, videosByToolCallId);
				return next ? { ...payload, messages: next } : undefined;
			}

			// Google Generative AI / Vertex (`contents[].parts`)
			const api = typeof model?.api === "string" ? model.api : "";
			if ((api === "google-generative-ai" || api === "google-vertex") && Array.isArray(payload.contents)) {
				const next = injectGeminiContents(payload.contents, loadAttachedInboxVideo, videosByToolCallId);
				return next ? { ...payload, contents: next } : undefined;
			}

			return undefined;
		});
	};
}

/**
 * Inject `video_url` content parts into OpenAI-compatible `messages` without mutating the input array.
 * Returns `undefined` when no message needed modification.
 */
function injectOpenAiMessages(
	messages: any[],
	model: any,
	loadAttachedInboxVideo: (relPath: string) => EncodedVideo | undefined,
	videosByToolCallId: BoundedVideoCache,
): any[] | undefined {
	let changed = false;
	const out: any[] = [];

	for (let i = 0; i < messages.length; i++) {
		const msg = messages[i];
		if (!msg || typeof msg !== "object") {
			out.push(msg);
			continue;
		}

		// A) Owner-attached videos referenced in user messages.
		if (msg.role === "user") {
			if (!hasOpenAiVideoPart(msg.content)) {
				const inboxPaths = extractAttachedInboxPaths(textOfOpenAiContent(msg.content));
				const videos = inboxPaths.map(loadAttachedInboxVideo).filter((v): v is EncodedVideo => v !== undefined);
				if (videos.length > 0) {
					const parts =
						typeof msg.content === "string"
							? [{ type: "text", text: msg.content }, ...videos.map(makeOpenAiVideoPart)]
							: Array.isArray(msg.content)
								? [...msg.content, ...videos.map(makeOpenAiVideoPart)]
								: videos.map(makeOpenAiVideoPart);
					out.push({ ...msg, content: parts });
					changed = true;
					continue;
				}
			}
			out.push(msg);
			continue;
		}

		// B) Contiguous `role: "tool"` batch: collect any videos from `read` calls and attach right after the batch.
		if (msg.role === "tool") {
			const batchVideos: EncodedVideo[] = [];
			let j = i;
			while (j < messages.length && messages[j]?.role === "tool") {
				const tm = messages[j];
				out.push(tm);
				const callId = typeof tm.tool_call_id === "string" ? tm.tool_call_id : "";
				const v = callId ? videosByToolCallId.get(callId) : undefined;
				if (v) batchVideos.push(v);
				j++;
			}
			i = j - 1;

			if (batchVideos.length > 0) {
				const videoParts = batchVideos.map(makeOpenAiVideoPart);
				const nextMsg = messages[j];
				// If pi-ai already inserted a synthetic user message for tool-result images (or an assistant bridge + user),
				// merge into it rather than producing consecutive user messages.
				if (nextMsg && nextMsg.role === "user" && !hasOpenAiVideoPart(nextMsg.content) && textOfOpenAiContent(nextMsg.content).startsWith("Attached image(s) from tool result:")) {
					const mergedParts =
						typeof nextMsg.content === "string"
							? [{ type: "text", text: nextMsg.content }, ...videoParts]
							: Array.isArray(nextMsg.content)
								? [...nextMsg.content, ...videoParts]
								: videoParts;
					out.push({ ...nextMsg, content: mergedParts });
					i = j; // Consumed nextMsg
					changed = true;
				} else {
					if (model?.compat?.requiresAssistantAfterToolResult) {
						out.push({ role: "assistant", content: "I have processed the tool results." });
					}
					out.push({
						role: "user",
						content: [{ type: "text", text: "Attached video(s) from tool result:" }, ...videoParts],
					});
					changed = true;
				}
			}
			continue;
		}

		out.push(msg);
	}

	return changed ? out : undefined;
}

/**
 * Inject `inlineData` video parts into Google Generative AI / Vertex `contents` without mutating input.
 */
function injectGeminiContents(
	contents: any[],
	loadAttachedInboxVideo: (relPath: string) => EncodedVideo | undefined,
	videosByToolCallId: BoundedVideoCache,
): any[] | undefined {
	let changed = false;
	const out: any[] = [];

	for (const entry of contents) {
		if (!entry || typeof entry !== "object" || !Array.isArray(entry.parts)) {
			out.push(entry);
			continue;
		}

		if (entry.role === "user" && !hasGeminiVideoPart(entry.parts)) {
			const extra: any[] = [];
			// 1. Owner-attached inbox videos in user text parts.
			const inboxPaths = extractAttachedInboxPaths(textOfGeminiParts(entry.parts));
			for (const p of inboxPaths) {
				const v = loadAttachedInboxVideo(p);
				if (v) extra.push(makeGeminiVideoPart(v));
			}
			// 2. Tool-result videos in functionResponse parts (Gemini carries tool results in user turns).
			for (const part of entry.parts) {
				const id = typeof part?.functionResponse?.id === "string" ? part.functionResponse.id : "";
				const v = id ? videosByToolCallId.get(id) : undefined;
				if (v) extra.push(makeGeminiVideoPart(v));
			}
			if (extra.length > 0) {
				out.push({ ...entry, parts: [...entry.parts, ...extra] });
				changed = true;
				continue;
			}
		}

		out.push(entry);
	}

	return changed ? out : undefined;
}
