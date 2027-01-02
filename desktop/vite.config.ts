import crypto from "node:crypto";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import esbuild from "esbuild";
import { defineConfig, type Plugin } from "vite";
import { CANVAS_CSP, DESIGN_CSP } from "./electron/daemon.ts";

/**
 * Two pages where desktop/ is the root: the app's, and the frame a view of the owner's runs in (view.html,
 * src/view-frame.ts). The mobile app and the web client build this page with this configuration too, from
 * a root of their own: they run no view, and get no view frame.
 */
function viewFrame(): Plugin {
	return {
		name: "pine-view-frame",
		apply: "build",
		// Only the app's own build: Storybook builds from this folder too, with an input of its own (iframe.html).
		config: (c) => (path.resolve(c.root ?? process.cwd()) === import.meta.dirname && !c.build?.rollupOptions?.input && !c.build?.rolldownOptions?.input ? { build: { rollupOptions: { input: { main: path.resolve(import.meta.dirname, "index.html"), view: path.resolve(import.meta.dirname, "view.html") } } } } : undefined),
	};
}

/**
 * The sandboxed Design artboard frame (design.html, src/design-frame.ts), emitted into every app
 * build (desktop, mobile Android/iOS, and web) — skipped only when a caller like Storybook supplies
 * its own entry point. Bundled as a standalone classic IIFE script (no `type="module"` / CORS fetch)
 * and paired with `<meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}" />` so it runs
 * identically inside `<iframe src="design.html" sandbox="allow-scripts">` (opaque origin `"null"`)
 * across Electron, Capacitor Android/iOS (which send no CORS headers), and the web client.
 */
function designFrame(): Plugin {
	let enabled = false;
	let target: string | string[] = "chrome140";
	let minify = true;
	return {
		name: "pine-design-frame",
		apply: "build",
		config(c) {
			enabled = !c.build?.rollupOptions?.input && !c.build?.rolldownOptions?.input;
		},
		configResolved(resolved) {
			if (resolved.build.target && resolved.build.target !== "modules") target = resolved.build.target;
			minify = Boolean(resolved.build.minify);
		},
		async generateBundle() {
			if (!enabled) return;
			const built = await esbuild.build({
				entryPoints: [path.resolve(import.meta.dirname, "src/design-frame.ts")],
				bundle: true,
				format: "iife",
				platform: "browser",
				target,
				minify,
				write: false,
			});
			const code = built.outputFiles[0]?.text;
			if (!code) throw new Error("pine-design-frame: esbuild produced no output for src/design-frame.ts");
			const hash = crypto.createHash("sha256").update(code).digest("hex").slice(0, 8);
			const jsFile = `assets/design-frame-${hash}.js`;
			this.emitFile({ type: "asset", fileName: jsFile, source: code });
			this.emitFile({
				type: "asset",
				fileName: "design.html",
				source: `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Design Artboard</title>
	</head>
	<body>
		<script src="./${jsFile}"></script>
	</body>
</html>
`,
			});
			this.emitFile({
				type: "asset",
				fileName: "canvas.html",
				source: `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Canvas</title>
	</head>
	<body>
		<script src="./${jsFile}"></script>
	</body>
</html>
`,
			});
		},
	};
}

export default defineConfig({
	base: "./",
	// No lightningcss on the CSS, neither Tailwind's pass nor Vite's minifier: lightningcss (1.33) folds
	// `animation-timeline` into the `animation` shorthand, which Chromium drops whole, and shadcn's
	// `scroll-fade` then never fades in a build (it does with `vite dev`). esbuild keeps the longhand.
	plugins: [react(), tailwindcss({ optimize: false }), designFrame(), viewFrame()],
	// "@/": the page's sources, the alias shadcn's components are written with.
	// The page's stand-in for the preload's bridge is for `npm run dev:preview` only (scripts/preview.ts
	// sets this true): in the app, in Storybook and in a build it is false, and the stand-in is left out.
	define: { __PINE_PREVIEW__: "false" },
	resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
	// The one file from outside this folder that the page is made of: the bars of a sound are measured by
	// pine's own code. A build takes it as it is; `vite dev` serves nothing from outside unless it is named.
	// The views' module (src/view-kit.ts) too: the frame gives it to the view it runs.
	server: { fs: { allow: [import.meta.dirname, path.resolve(import.meta.dirname, "../src/tui/levels.ts"), path.resolve(import.meta.dirname, "../src/view-kit.ts"), path.resolve(import.meta.dirname, "../src/design.ts"), path.resolve(import.meta.dirname, "../src/canvas.ts"), path.resolve(import.meta.dirname, "../src/quotes.ts"), path.resolve(import.meta.dirname, "../src/skill-suggest.ts"), path.resolve(import.meta.dirname, "../src/notifications.ts"), path.resolve(import.meta.dirname, "../src/a2a-sanitize.ts"), path.resolve(import.meta.dirname, "../src/live-links.ts")] } },
	// PINE_DESKTOP_DEBUG=1: a build that can be read, for an error that only says where it is in the bundle.
	worker: { format: "es" },
	build: { outDir: "dist", emptyOutDir: true, target: "chrome140", chunkSizeWarningLimit: 4000, minify: !process.env.PINE_DESKTOP_DEBUG, cssMinify: process.env.PINE_DESKTOP_DEBUG ? false : "esbuild" },
});
