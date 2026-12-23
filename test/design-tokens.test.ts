import assert from "node:assert/strict";
import { test } from "node:test";
import { extractCssTokens, extractTokens, patchCssTokens, patchHtmlTokens } from "../src/design.ts";
import { type DtcgToken, exportDtcgTokens, importDtcgTokens } from "../src/design-tokens.ts";

const asMap = (tokens: ReadonlyArray<{ name: string; value: string }>) =>
	Object.fromEntries(tokens.map((t) => [t.name, t.value]));

test("DTCG 2025.10 round-trips core types and preserves existing CSS font stacks", () => {
	const source = [
		{ name: "--accent", value: "rgba(16, 185, 129, 0.5)" },
		{ name: "--radius", value: "12px" },
		{ name: "--motion", value: "250ms" },
		{ name: "--font-sans", value: '"Space Grotesk", system-ui, sans-serif' },
		{ name: "--ratio", value: "1.5" },
	];
	const doc = exportDtcgTokens(source);
	const accent = (doc.color as Record<string, DtcgToken>).accent;

	assert.deepEqual(accent.$value, { colorSpace: "srgb", components: [0.062745, 0.72549, 0.505882], alpha: 0.5, hex: "#10b981" });
	assert.equal(accent.$extensions?.["com.figma.codeSyntax"].WEB, "var(--accent)");
	assert.deepEqual((doc.dimension as Record<string, DtcgToken>).radius.$value, { value: 12, unit: "px" });
	assert.deepEqual((doc.duration as Record<string, DtcgToken>).motion.$value, { value: 0.25, unit: "s" });
	assert.equal((doc.font as Record<string, DtcgToken>)["font-sans"].$value, "Space Grotesk");
	assert.equal((doc.number as Record<string, DtcgToken>).ratio.$value, 1.5);

	const reimported = importDtcgTokens(doc as Record<string, unknown>, source);
	assert.ok(reimported.ok);
	assert.equal(reimported.skipped.length, 0);
	assert.deepEqual(asMap(reimported.tokens), { ...asMap(source), "--motion": "0.25s" });
});

test("DTCG import resolves aliases, skips cycles, and applies CSS variable naming priority", () => {
	const existing = [
		{ name: "--space-md", value: "8px" },
		{ name: "--accent", value: "#000000" },
		{ name: "--text", value: "#111111" },
	];
	const res = importDtcgTokens(
		{
			brand: { bg: { $type: "color", $value: "#112233", $extensions: { "com.figma.codeSyntax": { WEB: "var(--custom-bg)" } } } },
			space: { md: { $type: "dimension", $value: { value: 16, unit: "px" } } },
			palette: { accent: { $type: "color", $value: "{brand.bg}" } },
			a: { text: { $type: "color", $value: "#222222" } },
			b: { text: { $type: "color", $value: "#333333" } },
			radius: { lg: { $type: "dimension", $value: { value: 8, unit: "px" } } },
			loop: { a: { $type: "color", $value: "{loop.b}" }, b: { $type: "color", $value: "{loop.a}" } },
		},
		existing,
	);
	assert.ok(res.ok);
	assert.equal(res.skipped.length, 2);
	assert.deepEqual(asMap(res.tokens), {
		"--custom-bg": "#112233", "--space-md": "16px", "--accent": "var(--custom-bg)",
		"--a-text": "#222222", "--b-text": "#333333", "--radius-lg": "8px",
	});
});

test("DTCG import reports invalid inputs structurally and patches CSS/HTML atomically", () => {
	assert.equal(importDtcgTokens("{bad json").ok, false);
	assert.equal(importDtcgTokens({}).ok, false);
	const unsupported = importDtcgTokens({ bad: { $type: "unknownType", $value: {} } });
	assert.ok(!unsupported.ok);
	assert.equal(unsupported.skipped?.length, 1);

	const css = ':root, [data-theme="dark"] {\n  --bg: #000000;\n}\n[data-theme="light"] {\n  --bg: #ffffff;\n}\n';
	const patchedCss = patchCssTokens(css, [{ name: "--bg", value: "#111111" }, { name: "--gap", value: "8px" }]);
	assert.deepEqual({ changed: patchedCss.changed, updated: patchedCss.updated, added: patchedCss.added }, { changed: true, updated: 1, added: 1 });
	assert.deepEqual(asMap(extractCssTokens(patchedCss.css)), { "--bg": "#111111", "--gap": "8px" });
	assert.ok(patchedCss.css.includes('[data-theme="light"] {\n  --bg: #ffffff;\n}'));

	const patchedHtml = patchHtmlTokens("<!doctype html><html><head></head><body></body></html>", [{ name: "--bg", value: "#111111" }]);
	assert.deepEqual({ changed: patchedHtml.changed, added: patchedHtml.added }, { changed: true, added: 1 });
	assert.deepEqual(asMap(extractTokens(patchedHtml.html)), { "--bg": "#111111" });
});
