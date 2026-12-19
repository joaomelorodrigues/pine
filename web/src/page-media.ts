// The daemon's pictures, video and sound in the page's iframe. The page has no network and an
// opaque origin, so an address the bridge served could not be loaded there: its media addresses
// (`MEDIA_BASE` of frame-bridge.ts, which desktop/src/api.ts builds them on) are never loaded as
// they are. The bytes are asked of the web bridge, which fetches them under the desktop's rules
// (`media` of host.ts), and the page makes its own object URL of them, which its policy allows
// (`blob:` in img-src and media-src).

import { MEDIA_MAX } from "./protocol.ts";

type Media = { type: string; bytes: Uint8Array };
type Entry = { url: string; size: number };

/** The most object URLs kept at once: the browser's view asks for a new picture several times a second. */
const KEPT = 64;

/** Requests for the same address share a download. Only completed URLs count toward the cache limits. */
export function mediaUrls(deps: {
	base: string;
	media(target: string): Promise<Media>;
	createObjectURL(blob: Blob): string;
	revokeObjectURL(url: string): void;
}) {
	const prefix = `${deps.base}/`;
	const pending = new Map<string, Promise<string | undefined>>();
	const made = new Map<string, Entry>();
	let size = 0;
	// Several downloads can finish in one turn. Give the elements a chance to start loading
	// their URLs before revoking any that fell out of the cache in that same turn.
	const evicted: string[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	const revoke = () => {
		timer = undefined;
		for (const url of evicted) deps.revokeObjectURL(url);
		evicted.length = 0;
	};
	const trim = () => {
		while (made.size > KEPT || size > MEDIA_MAX) {
			const [src, entry] = made.entries().next().value!;
			made.delete(src);
			size -= entry.size;
			evicted.push(entry.url);
		}
		if (evicted.length) timer ??= setTimeout(revoke, 0);
	};
	const download = async (src: string) => {
		try {
			return await deps.media(src.slice(deps.base.length));
		} catch {
			return undefined;
		}
	};
	return {
		clear() {
			pending.clear();
			for (const entry of made.values()) evicted.push(entry.url);
			made.clear();
			size = 0;
			clearTimeout(timer);
			revoke();
		},
		/** Whether an address is one of the daemon's media. */
		handles: (src: string) => src.startsWith(prefix),
		/** The object URL for a media address; none when the bridge refused it or it could not be had. */
		resolve(src: string): Promise<string | undefined> {
			const known = made.get(src);
			if (known) {
				made.delete(src);
				made.set(src, known);
				return Promise.resolve(known.url);
			}
			const running = pending.get(src);
			if (running) return running;
			const request = download(src).then((m) => {
				if (pending.get(src) !== request) return undefined;
				pending.delete(src);
				if (!m) return undefined;
				const blob = new Blob([m.bytes as Uint8Array<ArrayBuffer>], { type: m.type });
				const url = deps.createObjectURL(blob);
				made.set(src, { url, size: blob.size });
				size += blob.size;
				trim();
				return url;
			}).catch(() => undefined);
			pending.set(src, request);
			return request;
		},
	};
}

function targetWidthPx(sizes: string | null | undefined, viewportWidth: number, dpr: number): number {
	const vw = Math.max(320, Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280);
	const scale = Math.max(1, Number.isFinite(dpr) && dpr > 0 ? dpr : 1);
	if (sizes) {
		for (const raw of sizes.split(",")) {
			const clause = raw.trim();
			// Skip `auto` (flush runs before layout) so `sizes="auto, <fallback>"` uses its fallback length.
			if (!clause) continue;
			const m = /^(?:\(\s*(max|min)-width\s*:\s*([\d.]+)px\s*\)\s+)?([\d.]+)(px|vw)$/i.exec(clause);
			if (!m) continue;
			const bound = m[1]?.toLowerCase();
			const boundPx = m[2] ? Number(m[2]) : undefined;
			if (bound === "max" && boundPx !== undefined && vw > boundPx) continue;
			if (bound === "min" && boundPx !== undefined && vw < boundPx) continue;
			const val = Number(m[3]);
			const cssPx = m[4].toLowerCase() === "vw" ? (val / 100) * vw : val;
			if (cssPx > 0) return cssPx * scale;
		}
	}
	return vw * scale;
}

/** Pick the smallest width-descriptor candidate in `srcset` that meets `sizes` at `(viewportWidth, dpr)`. */
export function pickSrcSet(srcset: string, sizes: string | null | undefined, viewportWidth: number, dpr: number): string | undefined {
	const candidates: Array<{ url: string; w: number }> = [];
	for (const part of srcset.split(",")) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const tokens = trimmed.split(/\s+/);
		const url = tokens[0];
		const m = tokens[1] ? /^(\d+)w$/i.exec(tokens[1]) : null;
		if (url && m) candidates.push({ url, w: Number(m[1]) });
	}
	if (!candidates.length) return undefined;
	candidates.sort((a, b) => a.w - b.w);
	const needed = targetWidthPx(sizes, viewportWidth, dpr);
	return (candidates.find((c) => c.w >= needed) ?? candidates[candidates.length - 1]).url;
}

/**
 * Makes `src` (and `srcset` on `<img>`) of pictures, videos, sounds and their sources, whether set
 * as a property or as an attribute (React sets it so), go through `urls` when it is a media
 * address: the element gets the object URL once it is there, or an empty picture that fails to load
 * (so that its `onerror` runs) when there is none. Any other address is set as it is.
 */
export function installMedia(win: Window & typeof globalThis, urls: ReturnType<typeof mediaUrls>): void {
	// A host change can give the same path new bytes. Only the latest request may set src.
	const asked = new WeakMap<Element, Promise<string | undefined>>();
	const pending = new WeakMap<Element, { set: (this: Element, value: string) => void; src?: string; srcset?: string; scheduled: boolean }>();
	let broken: string | undefined;
	const setters = new Map<object, (this: Element, value: string) => void>();
	for (const proto of [win.HTMLImageElement.prototype, win.HTMLMediaElement.prototype, win.HTMLSourceElement.prototype]) {
		const own = Object.getOwnPropertyDescriptor(proto, "src")!;
		setters.set(proto, own.set!);
		Object.defineProperty(proto, "src", {
			...own,
			set(this: Element, value: string) {
				takeSrc(this, own.set!, String(value));
			},
		});
	}
	const imgSrcSet = setters.get(win.HTMLImageElement.prototype)!;
	const ownSrcset = Object.getOwnPropertyDescriptor(win.HTMLImageElement.prototype, "srcset");
	const nativeSrcset = ownSrcset?.set;
	if (ownSrcset && nativeSrcset) {
		Object.defineProperty(win.HTMLImageElement.prototype, "srcset", {
			...ownSrcset,
			set(this: Element, value: string) {
				takeSrcset(this, String(value));
			},
		});
	}
	const setterOf = (el: Element) => {
		for (const [proto, set] of setters) if (proto.isPrototypeOf(el)) return set;
		return undefined;
	};
	const resolveInto = (el: Element, set: (this: Element, value: string) => void, value: string) => {
		if (!urls.handles(value)) {
			asked.delete(el);
			return set.call(el, value);
		}
		const request = urls.resolve(value);
		asked.set(el, request);
		void request.then((url) => {
			if (asked.get(el) !== request) return;
			asked.delete(el);
			set.call(el, url ?? (broken ??= win.URL.createObjectURL(new win.Blob([], { type: "image/png" }))));
		});
	};
	const flush = (el: Element) => {
		const state = pending.get(el);
		if (!state) return;
		state.scheduled = false;
		const chosen = state.srcset ? pickSrcSet(state.srcset, el.getAttribute("sizes"), win.innerWidth, win.devicePixelRatio) : undefined;
		const target = chosen && urls.handles(chosen) ? chosen : state.src;
		if (target !== undefined) resolveInto(el, state.set, target);
	};
	const schedule = (el: Element, set: (this: Element, value: string) => void) => {
		let state = pending.get(el);
		if (!state) {
			state = { set, scheduled: false };
			pending.set(el, state);
		} else {
			state.set = set;
		}
		if (!state.scheduled) {
			state.scheduled = true;
			queueMicrotask(() => flush(el));
		}
		return state;
	};
	const takeSrc = (el: Element, set: (this: Element, value: string) => void, value: string) => {
		if (!urls.handles(value) && !pending.get(el)?.srcset) {
			asked.delete(el);
			pending.delete(el);
			return set.call(el, value);
		}
		const state = schedule(el, set);
		state.src = value;
	};
	const handlesSrcset = (value: string) =>
		value
			.split(",")
			.map((p) => p.trim().split(/\s+/)[0])
			.some((u) => Boolean(u && urls.handles(u)));
	const takeSrcset = (el: Element, value: string) => {
		if (!value || !handlesSrcset(value)) {
			const state = pending.get(el);
			if (state) state.srcset = undefined;
			nativeSrcset?.call(el, value);
			return;
		}
		// Never expose raw `pine-media://` URLs in native `srcset` inside the opaque-origin iframe.
		nativeSrcset?.call(el, "");
		const state = schedule(el, imgSrcSet);
		state.srcset = value;
	};
	const setAttribute = win.Element.prototype.setAttribute;
	win.Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
		const lower = String(name).toLowerCase();
		if (lower === "src") {
			const set = setterOf(this);
			if (set) return takeSrc(this, set, String(value));
		}
		if (lower === "srcset" && win.HTMLImageElement.prototype.isPrototypeOf(this)) {
			return takeSrcset(this, String(value));
		}
		const out = setAttribute.call(this, name, value);
		if (lower === "sizes" && pending.get(this)?.srcset) schedule(this, imgSrcSet);
		return out;
	};
	const removeAttribute = win.Element.prototype.removeAttribute;
	win.Element.prototype.removeAttribute = function (this: Element, name: string) {
		if (String(name).toLowerCase() === "srcset") {
			const state = pending.get(this);
			if (state) state.srcset = undefined;
		}
		return removeAttribute.call(this, name);
	};
}
