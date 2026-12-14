// Right-click menu for pictures, videos and sounds in conversations and side panels:
// "Copy Image" (pictures), "Copy Video" / "Copy Audio" (desktop file-reference copy) and
// "Show in Finder / Explorer / Files" (when backed by a local file on disk).
import type React from "react";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { api } from "./api.ts";
import { bridge, MEDIA_BASE } from "./bridge.ts";
import { attach } from "./Composer.tsx";
import { SHOW_IN } from "./FileActions.tsx";
import { copyImagePng, imageToPng, mediaPathOf } from "./image-copy.ts";
import { store, type Tab } from "./model.ts";
import { canShareFiles, shareBlob, shareBlobs, shareMedia } from "./share.ts";

export type MediaMenuKind = "image" | "video" | "audio";

export async function mediaMenu(kind: MediaMenuKind, src: string, element?: HTMLImageElement): Promise<void> {
	const mediaPath = store.local && !store.remote ? mediaPathOf(src, MEDIA_BASE) : undefined;
	const file = mediaPath ? await api.mediaPath(mediaPath) : undefined;
	const items: MenuEntry[] = [];
	if (kind === "image") items.push({ id: "copy", label: "Copy Image" });
	else if (file && bridge.copyFile) items.push({ id: "copy-file", label: kind === "video" ? "Copy Video" : "Copy Audio" });
	if (canShareFiles()) items.push({ id: "share", label: "Share…" });
	if (file) items.push({ id: "reveal", label: SHOW_IN[store.platform] ?? SHOW_IN.darwin });
	if (!items.length) return;
	const picked = await contextMenu(items);
	if (picked === "copy") {
		try {
			await copyImagePng(src, {
				mediaBase: MEDIA_BASE,
				fetchMedia: api.mediaBytes,
				element,
				copyViaBridge: bridge.copyImage,
			});
			store.flash("Copied the image.");
		} catch {
			store.flash("Could not copy the image.", "warn");
		}
	} else if (picked === "copy-file" && file && bridge.copyFile) {
		try {
			await bridge.copyFile(file);
			store.flash(kind === "video" ? "Copied the video." : "Copied the audio.");
		} catch {
			store.flash(kind === "video" ? "Could not copy the video." : "Could not copy the audio.", "warn");
		}
	} else if (picked === "share") {
		await shareMedia(kind, src);
	} else if (picked === "reveal" && file) {
		void bridge.reveal(file);
	}
}

export const onMediaContextMenu =
	(kind: MediaMenuKind, src: string) =>
	(e: React.MouseEvent<HTMLElement>) => {
		const canReveal = store.local && !store.remote && Boolean(mediaPathOf(src, MEDIA_BASE));
		if (kind !== "image" && !canReveal && !canShareFiles()) return;
		e.preventDefault();
		e.stopPropagation();
		void mediaMenu(kind, src, e.currentTarget instanceof HTMLImageElement ? e.currentTarget : undefined);
	};

function chatTabFor(where?: { agent: string; session?: string }): Tab | undefined {
	if (where) {
		const match = store.tabs.find(
			(t) => t.kind === "chat" && t.agent === where.agent && (where.session ? t.session === where.session : true),
		);
		if (match) return match;
	}
	return store.active?.kind === "chat" ? store.active : undefined;
}

/** Shared copy/attach/source-blob actions for `LightboxDialog` inside conversations. */
export function lightboxActions(src: string, where?: { agent: string; session?: string }) {
	const hasMediaPath = Boolean(mediaPathOf(src, MEDIA_BASE));
	const target = chatTabFor(where);
	return {
		resolveSourceBlob: hasMediaPath
			? () => imageToPng(src, { mediaBase: MEDIA_BASE, fetchMedia: api.mediaBytes })
			: undefined,
		onCopy: async (blob: Blob) => {
			try {
				if (bridge.copyImage) {
					await bridge.copyImage(new Uint8Array(await blob.arrayBuffer()));
				} else if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
					await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
				} else {
					throw new Error("clipboard image write is not supported");
				}
				store.flash("Copied the image.");
			} catch {
				store.flash("Could not copy the image.", "warn");
				throw new Error("copy failed");
			}
		},
		onShare: canShareFiles()
			? async (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => {
					await shareBlob(blob, name, { anchor });
				}
			: undefined,
		onShareMany: canShareFiles()
			? async (files: Array<{ blob: Blob; name: string }>, anchor?: { x: number; y: number; width: number; height: number }) => {
					await shareBlobs(files, { anchor });
				}
			: undefined,
		onAttach: target
			? async (file: File) => {
					const tab = chatTabFor(where) ?? target;
					await attach(tab, [file]);
					store.flash("Attached to the message.");
				}
			: undefined,
		onAttachMany: target
			? async (files: File[]) => {
					if (!files.length) return;
					const tab = chatTabFor(where) ?? target;
					await attach(tab, files);
					store.flash(files.length === 1 ? "Attached to the message." : `Attached ${files.length} images to the message.`);
				}
			: undefined,
	};
}
