// Pure helpers for building responsive daemon image variant URLs (`?w=320|640|960|1280|1920`)
// and HTML `srcSet` strings without touching DOM/React globals.

export const MEDIA_THUMB_WIDTHS = [320, 640, 960, 1280, 1920] as const;
export type MediaThumbWidth = (typeof MEDIA_THUMB_WIDTHS)[number];

const PEER_PREFIX = String.raw`(?:\/peers\/proxy\/[^/]+)?`;
const RESIZABLE_MEDIA_PATHS = [
	new RegExp(`^${PEER_PREFIX}\\/media\\/tool\\/[^/]+$`),
	new RegExp(`^${PEER_PREFIX}\\/media\\/share\\/[^/]+$`),
	new RegExp(`^${PEER_PREFIX}\\/shares\\/remote\\/[^/]+\\/media$`),
	/^\/share\/media\/[^/]+$/,
	new RegExp(`^${PEER_PREFIX}\\/tasks\\/\\d+\\/images\\/\\d+$`),
	new RegExp(`^${PEER_PREFIX}\\/agents\\/[^/]+\\/image$`),
	new RegExp(`^${PEER_PREFIX}\\/agents\\/[^/]+\\/design\\/asset$`),
	/^\/home\/media$/,
	/^\/releases\/media$/,
];

const NON_RASTER_EXT = /\.(?:mp4|webm|mov|m4v|ogv|mkv|avi|3gp|mp3|wav|ogg|oga|m4a|flac|aac|opus|weba|svg|svgz)$/i;

const KNOWN_MEDIA_PREFIX = /^(?:pine-media:\/\/[^/?#]+|\/__pine\/media|https:\/\/localhost\/_pine_media)(\/.*)$/;

function daemonMediaRest(url: string, mediaBase?: string): { prefix: string; rest: string } | undefined {
	if (!url) return undefined;
	if (mediaBase !== undefined) {
		if (!mediaBase || !url.startsWith(`${mediaBase}/`)) return undefined;
		const rest = url.slice(mediaBase.length);
		if (rest.startsWith("//")) return undefined;
		return { prefix: mediaBase, rest };
	}
	const m = KNOWN_MEDIA_PREFIX.exec(url);
	if (!m) return undefined;
	const rest = m[1];
	if (rest.startsWith("//")) return undefined;
	return { prefix: url.slice(0, url.length - rest.length), rest };
}

function safeDecode(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

function isNonRasterPath(raw: string): boolean {
	const cleaned = safeDecode(raw).split(/[?#]/, 1)[0];
	return NON_RASTER_EXT.test(cleaned);
}

function parseResizableMedia(url: string, mediaBase?: string): { prefix: string; pathname: string; query: string; hash: string } | undefined {
	const split = daemonMediaRest(url, mediaBase);
	if (!split) return undefined;
	const hashIdx = split.rest.indexOf("#");
	const hash = hashIdx >= 0 ? split.rest.slice(hashIdx) : "";
	const withoutHash = hashIdx >= 0 ? split.rest.slice(0, hashIdx) : split.rest;
	const qIdx = withoutHash.indexOf("?");
	const pathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
	const query = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";

	if (!RESIZABLE_MEDIA_PATHS.some((re) => re.test(pathname))) return undefined;
	if (isNonRasterPath(pathname)) return undefined;

	if (query) {
		for (const part of query.split("&")) {
			const eq = part.indexOf("=");
			const key = eq >= 0 ? part.slice(0, eq) : part;
			if (key === "path" || key === "file" || key === "url" || key === "ref") {
				const val = eq >= 0 ? part.slice(eq + 1) : "";
				if (isNonRasterPath(val)) return undefined;
			}
		}
	}

	return { prefix: split.prefix, pathname, query, hash };
}

/**
 * Append (or replace) `?w=<width>` on a daemon raster image URL.
 * Returns `url` unchanged for non-daemon URLs (`data:`, `blob:`, `http(s):`), browser frames,
 * videos, audio, SVGs, or unsupported widths.
 */
export function mediaVariant(url: string, w: MediaThumbWidth, mediaBase?: string): string {
	if (!(MEDIA_THUMB_WIDTHS as readonly number[]).includes(w)) return url;
	const parsed = parseResizableMedia(url, mediaBase);
	if (!parsed) return url;
	const parts = parsed.query ? parsed.query.split("&").filter((p) => p !== "" && !p.startsWith("w=")) : [];
	parts.push(`w=${w}`);
	return `${parsed.prefix}${parsed.pathname}?${parts.join("&")}${parsed.hash}`;
}

/**
 * Build a responsive `srcSet` (`320w, 640w, 960w, 1280w, 1920w`) for a daemon raster image URL.
 * Returns `undefined` for non-daemon URLs (`data:`, `blob:`, `http(s):`), browser frames,
 * videos, audio, or SVGs.
 */
export function mediaSrcSet(url: string, mediaBase?: string): string | undefined {
	const parsed = parseResizableMedia(url, mediaBase);
	if (!parsed) return undefined;
	const parts = parsed.query ? parsed.query.split("&").filter((p) => p !== "" && !p.startsWith("w=")) : [];
	const base = `${parsed.prefix}${parsed.pathname}`.replace(/ /g, "%20").replace(/,/g, "%2C");
	const hash = parsed.hash.replace(/ /g, "%20").replace(/,/g, "%2C");
	return MEDIA_THUMB_WIDTHS.map((w) => {
		const q = [...parts, `w=${w}`].join("&").replace(/ /g, "%20").replace(/,/g, "%2C");
		return `${base}?${q}${hash} ${w}w`;
	}).join(", ");
}
