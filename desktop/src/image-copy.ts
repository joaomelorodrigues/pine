// Turning an image shown in the page (daemon media, `data:`, or `blob:`) into PNG bytes and writing
// it to the clipboard. Pure helpers so unit tests can run under plain Node without a browser window.

const mimeOf = (type: string) => type.split(";")[0].trim().toLowerCase();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
	const raw = atob(b64.replace(/\s+/g, ""));
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	return bytes;
}

/** The daemon API path behind a media URL (`${mediaBase}/...`), or undefined for other URLs. */
export function mediaPathOf(src: string, mediaBase: string): string | undefined {
	if (!mediaBase || !src.startsWith(`${mediaBase}/`)) return undefined;
	const rest = src.slice(mediaBase.length);
	return rest.startsWith("//") ? undefined : rest;
}

/** Decodes a raster `data:image/...` URI (never SVG). */
export function dataImageOf(src: string): { mime: string; bytes: Uint8Array<ArrayBuffer> } | undefined {
	const m = /^data:(image\/[^;,]+)(;base64)?,(.*)$/is.exec(src);
	if (!m) return undefined;
	const mime = mimeOf(m[1]);
	if (mime.startsWith("image/svg")) return undefined;
	const bytes = m[2] ? decodeBase64(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
	return { mime, bytes };
}

function loadImg(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error("could not load image"));
		img.src = url;
	});
}

function drawToPng(img: HTMLImageElement): Promise<Blob> {
	const w = img.naturalWidth || img.width;
	const h = img.naturalHeight || img.height;
	if (!w || !h) return Promise.reject(new Error("empty image"));
	const canvas = document.createElement("canvas");
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext("2d");
	if (!ctx) return Promise.reject(new Error("no canvas context"));
	ctx.drawImage(img, 0, 0, w, h);
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("could not encode png"))), "image/png");
	});
}

async function blobToPng(blob: Blob): Promise<Blob> {
	if (mimeOf(blob.type) === "image/png") return blob;
	const url = URL.createObjectURL(blob);
	try {
		return await drawToPng(await loadImg(url));
	} finally {
		URL.revokeObjectURL(url);
	}
}

export interface ImageToPngOptions {
	mediaBase: string;
	fetchMedia: (path: string) => Promise<{ mime: string; base64: string }>;
	element?: HTMLImageElement;
	toPng?: (blob: Blob) => Promise<Blob>;
	drawElement?: (el: HTMLImageElement) => Promise<Blob>;
	loadElement?: (url: string) => Promise<HTMLImageElement>;
}

/** Resolves an image's `src` to a PNG `Blob`, preserving original bytes for PNGs and converting other raster formats. */
export async function imageToPng(src: string, opts: ImageToPngOptions): Promise<Blob> {
	const toPng = opts.toPng ?? blobToPng;
	const mediaPath = mediaPathOf(src, opts.mediaBase);
	if (mediaPath) {
		const got = await opts.fetchMedia(mediaPath);
		const mime = mimeOf(got.mime || "");
		if (!mime.startsWith("image/") || mime.startsWith("image/svg")) throw new Error("not a raster image");
		return toPng(new Blob([decodeBase64(got.base64)], { type: mime }));
	}
	if (src.startsWith("data:")) {
		const got = dataImageOf(src);
		if (!got) throw new Error("not a raster image");
		return toPng(new Blob([got.bytes], { type: got.mime }));
	}
	const draw = opts.drawElement ?? drawToPng;
	if (opts.element && opts.element.complete && opts.element.naturalWidth > 0) return draw(opts.element);
	const load = opts.loadElement ?? loadImg;
	return draw(await load(src));
}

export interface CopyImageOptions extends ImageToPngOptions {
	/** Desktop Electron bridge: writes the PNG directly to the OS clipboard in the main process. */
	copyViaBridge?: (png: Uint8Array) => Promise<void>;
	/** Browser clipboard writer override for tests. */
	writeClipboard?: (png: Promise<Blob>) => Promise<void>;
}

/** Writes a ready PNG `Blob` to the clipboard (desktop bridge when present, browser Clipboard API otherwise). */
export async function copyPngBlob(blob: Blob, copyViaBridge?: (png: Uint8Array) => Promise<void>): Promise<void> {
	if (copyViaBridge) {
		await copyViaBridge(new Uint8Array(await blob.arrayBuffer()));
		return;
	}
	if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
		throw new Error("clipboard image write is not supported");
	}
	await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

/** Copies the image at `src` to the clipboard as PNG. */
export async function copyImagePng(src: string, opts: CopyImageOptions): Promise<void> {
	if (opts.copyViaBridge) {
		const png = await imageToPng(src, opts);
		await opts.copyViaBridge(new Uint8Array(await png.arrayBuffer()));
		return;
	}
	if (opts.writeClipboard) {
		await opts.writeClipboard(imageToPng(src, opts));
		return;
	}
	if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
		throw new Error("clipboard image write is not supported");
	}
	// Passing the promise inside ClipboardItem preserves browser user activation (required by Safari/WebKit).
	await navigator.clipboard.write([new ClipboardItem({ "image/png": imageToPng(src, opts) })]);
}
