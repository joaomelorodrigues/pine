// The mobile build of the desktop page, beside the desktop's own: the same styles, the policy the
// app's main process would send, and each build without the other's stand-in for Electron.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { build } from "vite";
import { CANVAS_CSP, DESIGN_CSP, pageCsp } from "../../desktop/electron/daemon.ts";

const mobile = path.resolve(import.meta.dirname, "..");
const desktop = path.resolve(mobile, "../desktop");
let out: string;

/** The built page's files, by path, and their text. */
function read(dir: string) {
	const files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.(js|html|css)$/.test(f));
	return new Map(files.map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));
}

/** The class names a style sheet has rules for (`.flex`, `.md\:px-4`...). */
function classes(css: string) {
	// A file's name (`url(./inter.woff2)`) has a dot too.
	return new Set([...css.replace(/url\([^)]*\)/g, "").matchAll(/\.(-?[A-Za-z_\\](?:\\.|[\w-])*)/g)].map((m) => m[1]));
}

let mobileBuild: Map<string, string>;
let iosBuild: Map<string, string>;
let desktopBuild: Map<string, string>;

before(async () => {
	out = fs.mkdtempSync(path.join(os.tmpdir(), "pine-mobile-build-"));
	// What `npm run sync` ships to Android (no mode named) and what `npm run sync:ios` ships to iOS.
	await build({ configFile: path.join(mobile, "vite.config.ts"), root: mobile, logLevel: "silent", build: { outDir: path.join(out, "mobile"), emptyOutDir: true } });
	await build({ configFile: path.join(mobile, "vite.config.ts"), root: mobile, mode: "ios", logLevel: "silent", build: { outDir: path.join(out, "ios"), emptyOutDir: true } });
	await build({ configFile: path.join(desktop, "vite.config.ts"), root: desktop, logLevel: "silent", build: { outDir: path.join(out, "desktop"), emptyOutDir: true } });
	mobileBuild = read(path.join(out, "mobile"));
	iosBuild = read(path.join(out, "ios"));
	desktopBuild = read(path.join(out, "desktop"));
});

after(() => fs.rmSync(out, { recursive: true, force: true }));

test("the mobile page has every style the desktop page has", () => {
	const css = (files: Map<string, string>) => [...files].filter(([f]) => f.endsWith(".css")).map(([, t]) => t).join("\n");
	const theirs = classes(css(desktopBuild));
	const ours = classes(css(mobileBuild));
	assert.ok(theirs.size > 500, `the desktop's style sheet has its utilities (${theirs.size})`);
	const missing = [...theirs].filter((c) => !ours.has(c));
	assert.deepEqual(missing, []);
});

test("the mobile page carries the desktop's content security policy, with the origin its media come from", () => {
	const html = mobileBuild.get("index.html")!;
	const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)];
	assert.equal(metas.length, 1);
	assert.equal(metas[0][1], pageCsp({ media: ["https://localhost"], frame: ["https://localhost/design.html", "https://localhost/canvas.html"] }));
	// Before any script of the page, so that it holds for all of them.
	assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"));
});

/** The one policy a built page carries, before any of its scripts. */
function policy(files: Map<string, string>) {
	const html = files.get("index.html")!;
	const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)];
	assert.equal(metas.length, 1);
	assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"));
	return metas[0][1];
}

test("the iOS page carries the same policy, with its media from the media scheme and nothing from the app's origin", () => {
	assert.equal(policy(iosBuild), "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: pine-media:; media-src 'self' blob: pine-media:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-src capacitor://localhost/design.html capacitor://localhost/canvas.html; object-src 'none'");
	assert.doesNotMatch(policy(iosBuild), /https:\/\/localhost/);
});

test("every build ships the sandboxed design.html frame with DESIGN_CSP and a classic script, while view.html stays desktop-only", () => {
	for (const [name, files] of [["android", mobileBuild], ["ios", iosBuild], ["desktop", desktopBuild]] as const) {
		const design = files.get("design.html");
		assert.ok(design, `${name} build ships design.html`);
		const metas = [...design.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)];
		assert.equal(metas.length, 1, `${name} design.html carries one CSP meta`);
		assert.equal(metas[0][1], DESIGN_CSP, `${name} design.html carries DESIGN_CSP`);
		assert.ok(design.indexOf("Content-Security-Policy") < design.indexOf("<script"), `${name} design.html CSP precedes script`);
		const script = design.match(/<script src="\.\/(assets\/design-frame-[0-9a-f]+\.js)"><\/script>/);
		assert.ok(script, `${name} design.html loads a classic non-module bundle (no CORS fetch under opaque origin)`);
		assert.ok(files.has(script[1]), `${name} build emits ${script[1]}`);

		const canvas = files.get("canvas.html");
		assert.ok(canvas, `${name} build ships canvas.html`);
		const cMetas = [...canvas.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)];
		assert.equal(cMetas.length, 1, `${name} canvas.html carries one CSP meta`);
		assert.equal(cMetas[0][1], CANVAS_CSP, `${name} canvas.html carries CANVAS_CSP`);
		assert.ok(canvas.indexOf("Content-Security-Policy") < canvas.indexOf("<script"), `${name} canvas.html CSP precedes script`);
		const cScript = canvas.match(/<script src="\.\/(assets\/design-frame-[0-9a-f]+\.js)"><\/script>/);
		assert.ok(cScript && files.has(cScript[1]), `${name} canvas.html loads the emitted classic bundle`);
	}
	assert.equal(mobileBuild.has("view.html"), false, "Android build ships no view.html");
	assert.equal(iosBuild.has("view.html"), false, "iOS build ships no view.html");
	assert.equal(desktopBuild.has("view.html"), true, "desktop build ships view.html");
});

test("the iOS page is not zoomed into a field it focuses and covers the screen, and Android's viewport is unchanged", () => {
	const viewport = (files: Map<string, string>) => files.get("index.html")?.match(/<meta name="viewport" content="([^"]*)"/)?.[1];
	assert.equal(viewport(iosBuild), "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover");
	assert.equal(viewport(mobileBuild), "width=device-width, initial-scale=1");
});

test("the Android page's policy lets nothing come from the iOS media scheme", () => {
	assert.doesNotMatch(policy(mobileBuild), /pine-media:/);
});

/** Preview stand-in routes live under `/__pine/` (distinct from P2P live-share embeds under `__pine_share__/`). */
const PREVIEW_ROUTE = /__pine\\?\//;

test("the iOS page has every style the Android page has, and its bridge", () => {
	const css = (files: Map<string, string>) => [...files].filter(([f]) => f.endsWith(".css")).map(([, t]) => t).join("\n");
	const missing = [...classes(css(mobileBuild))].filter((c) => !classes(css(iosBuild)).has(c));
	assert.deepEqual(missing, []);
	const all = [...iosBuild.values()].join("\n");
	assert.match(all, /pine-media:\/\/daemon/);
	for (const [f, text] of iosBuild) assert.doesNotMatch(text, PREVIEW_ROUTE, f);
});

test("the iOS page keeps itself inside the safe area, and the Android and desktop pages have no such rule", () => {
	const css = (files: Map<string, string>) => [...files].filter(([f]) => f.endsWith(".css")).map(([, t]) => t).join("\n");
	assert.match(css(iosBuild), /#root\{[^}]*env\(safe-area-inset-top\)/);
	// In landscape the sensor housing lies at a side: each side sheet keeps clear of its own side.
	// The side bar on a phone is a sheet whose data-slot is "sidebar": the rules name it too.
	const sides = (side: string) => new RegExp(`:is\\(\\[data-slot=sheet-content\\],\\[data-slot=sidebar\\]\\[data-mobile\\]\\)\\[data-side=${side}\\]\\{padding-${side}:env\\(safe-area-inset-${side}\\)\\}`);
	assert.match(css(iosBuild), sides("left"));
	assert.match(css(iosBuild), sides("right"));
	assert.doesNotMatch(css(mobileBuild), /safe-area-inset/);
	assert.doesNotMatch(css(desktopBuild), /safe-area-inset/);
});

test("built style sheets keep the WebKit content-visibility override without unprefixing -webkit-backdrop-filter", () => {
	const css = (files: Map<string, string>) => [...files].filter(([f]) => f.endsWith(".css")).map(([, t]) => t).join("\n");
	const rule = /@supports\s*\(not\s*\(overflow-anchor:\s*auto\)\)\s*or\s*\(-webkit-backdrop-filter:\s*none\)\s*\{\[data-slot=["']?message-scroller-item["']?\]\{([^}]*)\}\}/;
	for (const [name, files] of [["ios", iosBuild], ["mobile", mobileBuild], ["desktop", desktopBuild]] as const) {
		const match = css(files).match(rule);
		assert.ok(match, `${name} build preserves @supports (... or (-webkit-backdrop-filter: none)) for message-scroller-item`);
		assert.match(match[1], /content-visibility:\s*visible/, `${name} disables content-visibility: auto`);
		assert.match(match[1], /contain-intrinsic-size:\s*none/, `${name} clears contain-intrinsic-size`);
	}
});

test("built style sheets hide the message scrollbar while autoscrolling without matching [data-slot] scrollbars", () => {
	const css = (files: Map<string, string>) => [...files].filter(([f]) => f.endsWith(".css")).map(([, t]) => t).join("\n");
	for (const [name, files] of [["ios", iosBuild], ["mobile", mobileBuild], ["desktop", desktopBuild]] as const) {
		const sheet = css(files);
		assert.match(sheet, /\[data-slot=["']?message-scroller["']?\]\[data-autoscrolling\]\s*>\s*\[data-message-scrollbar\]:not\(:hover\):not\(:active\)\{/, `${name} scopes the autoscrolling scrollbar hide to [data-message-scrollbar]`);
		assert.doesNotMatch(sheet, /\[data-autoscrolling\]\s*>\s*\[data-slot=["']?scroll-area-scrollbar["']?\]/, `${name} does not match [data-slot] scrollbars under [data-autoscrolling]`);
	}
});

test("the mobile page installs its bridge and has nothing of the preview's stand-in", () => {
	const all = [...mobileBuild.values()].join("\n");
	assert.match(all, /_pine_media/, "the mobile bridge is in");
	for (const [f, text] of mobileBuild) assert.doesNotMatch(text, PREVIEW_ROUTE, f);
});

test("the desktop page has nothing of the mobile bridge or preview stand-in", () => {
	for (const [f, text] of desktopBuild) {
		assert.doesNotMatch(text, /_pine_media/, f);
		assert.doesNotMatch(text, /registerPlugin|Capacitor/, f);
		assert.doesNotMatch(text, PREVIEW_ROUTE, f);
	}
});
