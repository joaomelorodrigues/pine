// The colors of code and the language of a file by its name, for the editor (Editor.tsx) and for the code inside
// Markdown that is changed as it reads (markdown-live.tsx).
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, type TagStyle } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags as t } from "@lezer/highlight";

// The editor says what a token is and what it looks like. The colors are tokens of index.css
// (`--code-*`), so light and dark differ there and nowhere else.
const TOKENS = [
	{ tag: [t.comment], color: "var(--code-comment)", fontStyle: "italic" },
	{ tag: [t.meta], color: "var(--code-meta)", fontStyle: "var(--code-meta-style)" },
	{ tag: [t.keyword], color: "var(--code-keyword)" },
	{ tag: [t.definitionKeyword], color: "var(--code-definition)" },
	{ tag: [t.controlKeyword], color: "var(--code-control)" },
	{ tag: [t.moduleKeyword, t.modifier, t.operatorKeyword, t.self], color: "var(--code-modifier)" },
	{ tag: [t.string, t.special(t.string)], color: "var(--code-string)" },
	{ tag: [t.regexp, t.escape], color: "var(--code-regexp)" },
	{ tag: [t.number, t.atom, t.url, t.bool], color: "var(--code-literal)" },
	{ tag: [t.null], color: "var(--code-null)" },
	{ tag: [t.variableName, t.propertyName], color: "var(--code-name)" },
	{ tag: [t.attributeName], color: "var(--code-attribute)", fontStyle: "var(--code-attribute-style)" },
	{ tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--code-call)" },
	{ tag: [t.function(t.definition(t.variableName)), t.definition(t.function(t.propertyName)), t.className, t.definition(t.className)], color: "var(--code-function)" },
	{ tag: [t.typeName], color: "var(--code-type)" },
	{ tag: [t.namespace], color: "var(--code-namespace)" },
	{ tag: [t.tagName], color: "var(--code-tag)" },
	{ tag: [t.heading], color: "var(--code-heading)", fontWeight: "var(--font-weight-semibold)" },
	{ tag: [t.emphasis], color: "var(--code-emphasis)", fontStyle: "italic" },
	{ tag: [t.strong], color: "var(--code-emphasis)", fontWeight: "var(--font-weight-semibold)" },
	{ tag: [t.link], color: "var(--code-link)", textDecoration: "underline" },
	{ tag: [t.inserted], color: "var(--code-inserted)" },
	{ tag: [t.deleted, t.invalid], color: "var(--code-deleted)" },
	{ tag: [t.punctuation, t.bracket], color: "var(--code-punctuation)" },
	{ tag: [t.operator], color: "var(--code-operator)" },
] satisfies TagStyle[];

export const colors = HighlightStyle.define(TOKENS);

/** The same for Markdown drawn as it reads (markdown-live.tsx): its words in the page's ink, the code in it in code's colors. */
const PROSE = new Set<unknown>([t.heading, t.emphasis, t.strong, t.link, t.url, t.escape]);
export const proseColors = HighlightStyle.define([
	...TOKENS.filter(({ tag }) => !tag.some((one) => PROSE.has(one))),
	{ tag: t.regexp, color: "var(--code-regexp)" },
	{ tag: [t.number, t.atom, t.bool], color: "var(--code-literal)" },
	{ tag: t.emphasis, fontStyle: "italic" },
	{ tag: t.strong, fontWeight: "var(--font-weight-semibold)" },
]);

export function language(file: string): Extension {
	const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
	if (["ts", "mts", "cts"].includes(ext)) return javascript({ typescript: true });
	if (ext === "tsx") return javascript({ typescript: true, jsx: true });
	if (["js", "mjs", "cjs", "jsx"].includes(ext)) return javascript({ jsx: true });
	if (["json", "jsonc"].includes(ext)) return json();
	if (["md", "markdown", "mdx"].includes(ext)) return markdown();
	if (["css", "scss"].includes(ext)) return css();
	if (["html", "htm", "vue", "svelte", "xml", "svg"].includes(ext)) return html();
	if (ext === "py") return python();
	if (ext === "rs") return rust();
	if (["yml", "yaml"].includes(ext)) return yaml();
	return [];
}
