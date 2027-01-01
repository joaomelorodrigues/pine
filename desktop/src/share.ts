// Renderer-side helpers for native outbound sharing across macOS, iOS, Android, and Web Share API.
// Controls are shown only where the device exposes a native share sheet (`store.shareSupport`).
import { Share2Icon, ShareIcon, type LucideIcon } from "lucide-react";
import { suggestedDownloadName } from "../electron/daemon.ts";
import {
	cleanShareFileName,
	extensionForMime,
	MAX_SHARE_FILES,
	mimeFromFileName,
	type OutgoingShareFile,
} from "../electron/share.ts";

export { MAX_SHARE_FILES };
import { agentBasePath, api } from "./api.ts";
import { bridge, MEDIA_BASE, type OutgoingShare, type ShareAnchor, type ShareOutcome } from "./bridge.ts";
import { mediaPathOf } from "./image-copy.ts";
import { store, type Tab } from "./model.ts";
import { errText } from "./text.ts";

/** Whether the current device follows Apple's share icon idiom (`square.and.arrow.up`). */
function isAppleDevice(): boolean {
	if (store.platform === "darwin" || store.platform === "ios") return true;
	if (store.platform === "web" && typeof navigator !== "undefined") {
		return /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
	}
	return false;
}

/** Platform-idiomatic Share glyph: Apple box-and-arrow on macOS/iOS, Material connected-nodes elsewhere. */
export function shareIcon(): LucideIcon {
	return isAppleDevice() ? ShareIcon : Share2Icon;
}

/** Whether this device has a native share sheet for text and links. */
export function canShareText(): boolean {
	return Boolean(store.shareSupport && typeof bridge.share === "function");
}

/** Whether this device's native share sheet accepts files (images, media, documents). */
export function canShareFiles(): boolean {
	return Boolean(store.shareSupport?.files && typeof bridge.share === "function");
}

/** Viewport rectangle of a triggering element, used to anchor macOS ShareMenu / iPad popovers. */
export function anchorOf(el?: Element | null): ShareAnchor | undefined {
	if (!el || typeof el.getBoundingClientRect !== "function") return undefined;
	const r = el.getBoundingClientRect();
	if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return undefined;
	return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Hands a payload to `bridge.share`, staying silent on user cancel (`"dismissed"`) and flashing real failures. */
export async function runShare(payload: OutgoingShare): Promise<ShareOutcome | undefined> {
	if (typeof bridge.share !== "function") return undefined;
	try {
		return await bridge.share(payload);
	} catch (e) {
		store.flash(`Could not share: ${errText(e)}`, "warn", 5000);
		return undefined;
	}
}

export async function shareText(text: string, opts: { title?: string; anchor?: ShareAnchor } = {}): Promise<ShareOutcome | undefined> {
	const trimmed = text.trim();
	if (!trimmed || !canShareText()) return undefined;
	return runShare({
		...(opts.title ? { title: opts.title } : {}),
		text: trimmed,
		...(opts.anchor ? { anchor: opts.anchor } : {}),
	});
}

export async function shareUrl(url: string, opts: { title?: string; text?: string; anchor?: ShareAnchor } = {}): Promise<ShareOutcome | undefined> {
	if (!url || !canShareText()) return undefined;
	return runShare({
		...(opts.title ? { title: opts.title } : {}),
		...(opts.text ? { text: opts.text } : {}),
		url,
		...(opts.anchor ? { anchor: opts.anchor } : {}),
	});
}

export async function shareBlobs(
	items: ReadonlyArray<{ blob: Blob; name: string }>,
	opts: { title?: string; anchor?: ShareAnchor } = {},
): Promise<ShareOutcome | undefined> {
	if (!canShareFiles() || !items.length) return undefined;
	const limited = items.slice(0, MAX_SHARE_FILES);
	const used = new Set<string>();
	const files: OutgoingShareFile[] = [];
	for (const item of limited) {
		const mime = item.blob.type || mimeFromFileName(item.name);
		const ext = extensionForMime(mime);
		const clean = cleanShareFileName(item.name, `image${ext || ".png"}`);
		let finalName = clean.includes(".") || !ext ? clean : `${clean}${ext}`;
		if (used.has(finalName)) {
			const dot = finalName.lastIndexOf(".");
			const stem = dot > 0 ? finalName.slice(0, dot) : finalName;
			const suffix = dot > 0 ? finalName.slice(dot) : "";
			let n = 2;
			while (used.has(`${stem}-${n}${suffix}`)) n++;
			finalName = `${stem}-${n}${suffix}`;
		}
		used.add(finalName);
		files.push({ name: finalName, mime, data: new Uint8Array(await item.blob.arrayBuffer()) });
	}
	return runShare({
		title: opts.title ?? (files.length === 1 ? files[0].name : `${files.length} images`),
		files,
		...(opts.anchor ? { anchor: opts.anchor } : {}),
	});
}

export async function shareBlob(blob: Blob, name: string, opts: { title?: string; anchor?: ShareAnchor } = {}): Promise<ShareOutcome | undefined> {
	return shareBlobs([{ blob, name }], opts);
}

function base64ToBytes(b64: string): Uint8Array {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function guessMediaFileName(kind: "image" | "video" | "audio", src: string, mime: string): string {
	try {
		const u = new URL(src, "http://pine.local");
		const fromParam = u.searchParams.get("path") || u.searchParams.get("name");
		if (fromParam) return cleanShareFileName(fromParam);
		const seg = u.pathname.split("/").filter(Boolean).pop();
		if (seg && seg.includes(".")) return cleanShareFileName(seg);
	} catch {
		// fall back to generic name
	}
	const ext = extensionForMime(mime) || (kind === "image" ? ".png" : kind === "video" ? ".mp4" : ".mp3");
	return `${kind}${ext}`;
}

/** Whether the local macOS Electron daemon can hand local paths straight to ShareMenu without copying bytes. */
function canShareLocalPath(): boolean {
	return store.local && !store.remote && store.platform === "darwin";
}

/** Shares an image, video, or audio item via local file zero-copy (macOS local daemon) or fetched bytes. */
export async function shareMedia(kind: "image" | "video" | "audio", src: string, opts: { anchor?: ShareAnchor } = {}): Promise<ShareOutcome | undefined> {
	if (!canShareFiles()) return undefined;
	const mediaPath = mediaPathOf(src, MEDIA_BASE);
	if (mediaPath && canShareLocalPath()) {
		const localPath = await api.mediaPath(mediaPath);
		if (localPath) return runShare({ filePaths: [localPath], ...(opts.anchor ? { anchor: opts.anchor } : {}) });
	}
	try {
		if (mediaPath) {
			const res = await api.mediaBytes(mediaPath);
			const mime = res.mime || (kind === "image" ? "image/png" : "application/octet-stream");
			const name = guessMediaFileName(kind, src, mime);
			return await runShare({
				title: name,
				files: [{ name, mime, data: base64ToBytes(res.base64) }],
				...(opts.anchor ? { anchor: opts.anchor } : {}),
			});
		}
		const fetched = await fetch(src);
		if (!fetched.ok) throw new Error(`HTTP ${fetched.status}`);
		const blob = await fetched.blob();
		const mime = blob.type || (kind === "image" ? "image/png" : "application/octet-stream");
		const name = guessMediaFileName(kind, src, mime);
		return await shareBlob(blob, name, { title: name, anchor: opts.anchor });
	} catch (e) {
		store.flash(`Could not share: ${errText(e)}`, "warn", 5000);
		return undefined;
	}
}

/** Shares one or more files/folders from the Code pane (local zero-copy on macOS, daemon download elsewhere). */
export async function shareWorkspacePaths(
	tab: Tab,
	paths: string[],
	isDir: (path: string) => boolean,
	root?: string,
	anchor?: ShareAnchor,
): Promise<ShareOutcome | undefined> {
	if (!canShareFiles() || !paths.length) return undefined;
	if (canShareLocalPath() && root && tab.kind !== "peer-chat") {
		const filePaths = paths.map((p) => (p ? `${root}/${p}` : root));
		return runShare({ filePaths, ...(anchor ? { anchor } : {}) });
	}
	const name = suggestedDownloadName(paths, isDir, root);
	return runShare({
		title: name,
		download: {
			url: `${agentBasePath(tab.agent)}/view/download`,
			body: { session: tab.viewSession, folder: tab.viewFolder, paths },
			name,
			mime: mimeFromFileName(name),
		},
		...(anchor ? { anchor } : {}),
	});
}

/** Shares a non-secret file from pine's home Files tab (local zero-copy on macOS, `/home/download` elsewhere). */
export async function shareHomeFile(file: string, root?: string, anchor?: ShareAnchor): Promise<ShareOutcome | undefined> {
	if (!canShareFiles() || !file) return undefined;
	if (canShareLocalPath() && root) {
		return runShare({ filePaths: [`${root}/${file}`], ...(anchor ? { anchor } : {}) });
	}
	const name = file.slice(file.lastIndexOf("/") + 1);
	return runShare({
		title: name,
		download: { url: "/home/download", body: { path: file }, name, mime: mimeFromFileName(name) },
		...(anchor ? { anchor } : {}),
	});
}

/** Shares a conversation as a `.md` file (when file sharing is supported) or plain Markdown text. */
export async function shareConversation(agent: string, session: string, full = false, anchor?: ShareAnchor): Promise<ShareOutcome | undefined> {
	if (!canShareText()) return undefined;
	const text = await store.attempt(() => store.markdownFor(agent, session, full));
	if (!text) return undefined;
	const name = cleanShareFileName(`pine-${agent}-${session}-${new Date().toISOString().slice(0, 10)}.md`, "conversation.md");
	if (canShareFiles()) {
		return runShare({
			title: name,
			files: [{ name, mime: "text/markdown", data: new TextEncoder().encode(text) }],
			...(anchor ? { anchor } : {}),
		});
	}
	return runShare({ title: name, text, ...(anchor ? { anchor } : {}) });
}
