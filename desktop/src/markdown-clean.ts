// Sanitization schema for agent markdown answers (used by desktop/src/markdown.tsx).
// Kept in a React-free leaf module so security unit tests can verify it directly in plain Node.
import type { Options as Schema } from "rehype-sanitize";

/** The tags and attributes an answer keeps. Everything else is taken away, its words kept; what is in `strip` goes with its words. */
export const CLEAN: Schema = {
	tagNames: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "del", "s", "ins", "mark", "sub", "sup", "small", "kbd", "samp", "var", "code", "pre", "blockquote", "q", "cite", "abbr", "dfn", "time", "ul", "ol", "li", "dl", "dt", "dd", "a", "img", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "details", "summary", "div", "span", "section", "figure", "figcaption", "ruby", "rt", "rp", "wbr"],
	attributes: {
		a: ["href", "title"],
		img: ["src", "alt", "title"],
		// The language of a code block, which the highlighter reads; no other class survives.
		// And the rest of a block's opening line, read for its `title="…"` (a file's name), drawn as text.
		code: [["className", /^language-./], "metastring"],
		th: ["align", "colSpan", "rowSpan", "scope"],
		td: ["align", "colSpan", "rowSpan"],
		ol: ["start", "reversed"],
		// GFM's mark on its footnotes, which are drawn smaller; nothing else reads it.
		section: ["dataFootnotes"],
		// A task's state, which taskBoxes puts there: drawn as a box that cannot be changed.
		li: ["value", ["dataTask", "done", "todo"]],
		details: ["open"],
		abbr: ["title"],
		time: ["dateTime"],
		"*": ["lang", "dir"],
	},
	protocols: { href: ["http", "https", "mailto"], src: ["http", "https", "data"] },
	ancestors: { tbody: ["table"], td: ["table"], th: ["table"], thead: ["table"], tfoot: ["table"], tr: ["table"], caption: ["table"] },
	strip: ["script", "style", "template", "textarea", "select", "noscript", "title", "iframe", "frame", "object", "embed", "svg", "math", "video", "audio"],
	clobber: [],
	clobberPrefix: "",
};

/** Whether a file path is Markdown and can be shown rendered in the file viewer. */
export const isMarkdownFile = (file: string): boolean => /\.(?:md|markdown|mdx)$/i.test(file);

const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/**
 * Validates and normalizes a workspace-relative local file link from Markdown.
 * Returns a clean POSIX-style relative path (without leading `./` or `#fragment`),
 * or `undefined` for URLs, URI schemes (`http:`, `file:`, `javascript:`, `data:`, `mailto:`,
 * Windows drives), absolute paths, backslashes, `..` traversal, query strings, control chars,
 * or synthetic share media paths.
 */
export function safeLocalFilePath(raw: string): string | undefined {
	if (!raw || raw.length > 1000) return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.startsWith("#") || CONTROL_CHARS.test(trimmed)) return undefined;
	const hash = trimmed.indexOf("#");
	const beforeHash = hash >= 0 ? trimmed.slice(0, hash) : trimmed;
	if (!beforeHash || beforeHash.includes("?") || beforeHash.includes("\\") || URI_SCHEME.test(beforeHash)) return undefined;
	let decoded: string;
	try {
		decoded = decodeURIComponent(beforeHash);
	} catch {
		return undefined;
	}
	if (!decoded || decoded.length > 1000 || CONTROL_CHARS.test(decoded)) return undefined;
	if (decoded.startsWith("/") || decoded.endsWith("/") || decoded.includes("//") || decoded.includes("\\") || decoded.includes("?")) return undefined;
	if (URI_SCHEME.test(decoded) || decoded === "~" || decoded.startsWith("~/")) return undefined;
	const parts: string[] = [];
	for (const seg of decoded.split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") return undefined;
		parts.push(seg);
	}
	if (!parts.length || parts[0] === "__pine_share__") return undefined;
	return parts.join("/");
}
