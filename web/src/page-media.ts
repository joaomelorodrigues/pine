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

/**
 * Makes `src` of pictures, videos, sounds and their sources, whether set as a property or as an
 * attribute (React sets it so), go through `urls` when it is a media address: the element gets
 * the object URL once it is there, or an empty picture that fails to load (so that its `onerror`
 * runs) when there is none. Any other address is set as it is.
 */
export function installMedia(win: Window & typeof globalThis, urls: ReturnType<typeof mediaUrls>): void {
	// A host change can give the same path new bytes. Only the latest request may set src.
	const asked = new WeakMap<Element, Promise<string | undefined>>();
	let broken: string | undefined;
	const setters = new Map<object, (this: Element, value: string) => void>();
	for (const proto of [win.HTMLImageElement.prototype, win.HTMLMediaElement.prototype, win.HTMLSourceElement.prototype]) {
		const own = Object.getOwnPropertyDescriptor(proto, "src")!;
		setters.set(proto, own.set!);
		Object.defineProperty(proto, "src", {
			...own,
			set(this: Element, value: string) {
				take(this, own.set!, String(value));
			},
		});
	}
	const setterOf = (el: Element) => {
		for (const [proto, set] of setters) if (proto.isPrototypeOf(el)) return set;
		return undefined;
	};
	const take = (el: Element, set: (this: Element, value: string) => void, value: string) => {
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
	const setAttribute = win.Element.prototype.setAttribute;
	win.Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
		const set = String(name).toLowerCase() === "src" ? setterOf(this) : undefined;
		if (set) return take(this, set, String(value));
		return setAttribute.call(this, name, value);
	};
}
