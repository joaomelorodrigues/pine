// Pure-Node Tier 1 renderer security boundaries (no Electron, no browser):
// - Markdown CLEAN schema strips active HTML, scripts, forms, frames, svg, media, event handlers,
//   styles, classes, ids, and javascript: links while keeping safe data: images and http(s) links.
// - Page CSP and View CSP block external fetches and lock view frames down.
// - Electron BrowserWindow enforces nodeIntegration: false, contextIsolation: true, sandbox: true.
// - View iframe uses sandbox="allow-scripts" only (never allow-same-origin or forms/popups).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import rehypeSanitize from "rehype-sanitize";
import { CANVAS_CSP, DESIGN_CSP, pageCsp, pagePermits, VIEW_CSP } from "../electron/daemon.ts";
import { cleanShareFileName, isShareUrl, MAX_SHARE_FILE_BYTES, MAX_SHARE_FILES, validateSharePayload } from "../electron/share.ts";
import { MERMAID_SECURITY_CONFIG, prepareMermaidSource, sanitizeMermaidSvg } from "../src/lib/mermaid-safe.ts";
import { CLEAN, parentDirOf, resolveMarkdownMediaPath, safeLocalFilePath, safeToolFilePath } from "../src/markdown-clean.ts";
import { questionMediaKind, safeQuestionMediaPath } from "../src/questions.ts";
import { viewStateOf } from "../src/view-state.ts";
import { World } from "../src/view-world.ts";

const root = path.resolve(import.meta.dirname, "..");

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; value?: string; children?: HastNode[] };

function walk(node: HastNode, visit: (n: HastNode) => void) {
	visit(node);
	for (const c of node.children ?? []) walk(c, visit);
}

test("CLEAN strips scripts, styles, forms, frames, svg, media, event handlers, and javascript: URLs", () => {
	const sanitize = rehypeSanitize(CLEAN) as (tree: HastNode) => HastNode;
	const tree: HastNode = {
		type: "root",
		children: [
			{ type: "element", tagName: "script", properties: {}, children: [{ type: "text", value: "window.hacked=1" }] },
			{ type: "element", tagName: "style", properties: {}, children: [{ type: "text", value: "body{display:none}" }] },
			{ type: "element", tagName: "iframe", properties: { src: "https://evil.example" }, children: [] },
			{ type: "element", tagName: "svg", properties: {}, children: [{ type: "element", tagName: "circle", properties: { r: "5" }, children: [] }] },
			{ type: "element", tagName: "video", properties: { src: "https://evil.example/v.mp4" }, children: [] },
			{ type: "element", tagName: "object", properties: { data: "x" }, children: [] },
			{ type: "element", tagName: "form", properties: { action: "https://evil.example" }, children: [{ type: "element", tagName: "input", properties: { name: "q" }, children: [] }] },
			{ type: "element", tagName: "a", properties: { href: "javascript:window.hacked=2" }, children: [{ type: "text", value: "bad" }] },
			{ type: "element", tagName: "a", properties: { href: "https://example.com/docs" }, children: [{ type: "text", value: "good" }] },
			{ type: "element", tagName: "div", properties: { style: "color:red", className: ["evil"], id: "evil", dataX: "1", ariaLabel: "evil", onclick: "window.hacked=4" }, children: [{ type: "text", value: "styled" }] },
			{ type: "element", tagName: "img", properties: { src: "data:image/png;base64,AAAA", alt: "dot" }, children: [] },
		],
	};

	const out = sanitize(tree);
	const tags: string[] = [];
	const attrs: Record<string, Record<string, unknown>> = {};
	const texts: string[] = [];
	walk(out, (n) => {
		if (n.type === "element" && n.tagName) {
			tags.push(n.tagName);
			attrs[n.tagName] = { ...(attrs[n.tagName] ?? {}), ...(n.properties ?? {}) };
		}
		if (n.type === "text" && n.value) texts.push(n.value);
	});

	for (const forbidden of ["script", "style", "iframe", "svg", "video", "object", "form", "input"]) {
		assert.equal(tags.includes(forbidden), false, `CLEAN must strip <${forbidden}>`);
	}
	assert.equal(texts.some((t) => t.includes("hacked") || t.includes("display:none")), false, "stripped tag text must not survive");
	assert.equal(attrs.a?.href, "https://example.com/docs", "https link kept, javascript: link dropped");
	assert.equal(attrs.img?.src, "data:image/png;base64,AAAA", "data: image kept");
	assert.deepEqual(attrs.div, {}, "div keeps no style, class, id, data-*, aria-*, or onclick");
	assert.deepEqual(CLEAN.clobber, [], "clobber disabled (no user-content ids)");
});

test("CSP and Electron webPreferences isolate renderer and sandbox view frames", () => {
	const csp = pageCsp({ frame: ["app://pine/view.html"] });
	assert.match(csp, /default-src 'none'/);
	assert.match(csp, /script-src 'self'/);
	assert.match(csp, /connect-src 'self'/);
	assert.match(csp, /object-src 'none'/);
	assert.match(csp, /base-uri 'none'/);
	assert.match(csp, /form-action 'none'/);
	assert.match(csp, /frame-src app:\/\/pine\/view\.html/);
	assert.doesNotMatch(csp, /img-src[^;]*https?:/, "page CSP never allows remote http(s) image fetches");

	assert.match(VIEW_CSP, /default-src 'none'/);
	assert.match(VIEW_CSP, /connect-src 'none'/);
	assert.match(VIEW_CSP, /img-src data: blob:/);

	assert.match(DESIGN_CSP, /default-src 'none'/);
	assert.match(DESIGN_CSP, /script-src 'self' blob:/);
	assert.doesNotMatch(DESIGN_CSP, /script-src[^;]*'unsafe-inline'/, "DESIGN_CSP must never allow inline scripts");
	assert.doesNotMatch(DESIGN_CSP, /script-src[^;]*https?:/, "DESIGN_CSP must never allow remote scripts");
	assert.match(DESIGN_CSP, /connect-src 'none'/);
	assert.match(DESIGN_CSP, /frame-src 'none'/);
	assert.match(DESIGN_CSP, /object-src 'none'/);
	assert.match(DESIGN_CSP, /img-src data: blob:/);

	assert.match(CANVAS_CSP, /default-src 'none'/);
	assert.match(CANVAS_CSP, /script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval' https:/);
	assert.doesNotMatch(CANVAS_CSP, /script-src[^;]*'unsafe-inline'/, "CANVAS_CSP must never allow inline scripts");
	assert.doesNotMatch(CANVAS_CSP, /script-src[^;]*http:/, "CANVAS_CSP must never allow plaintext http scripts");
	assert.match(CANVAS_CSP, /connect-src data: blob: https: wss: ws:\/\/localhost:\* ws:\/\/127\.0\.0\.1:\*/);
	assert.doesNotMatch(CANVAS_CSP, /connect-src[^;]*http:/, "CANVAS_CSP must keep plaintext http out of direct browser fetch");
	assert.match(CANVAS_CSP, /worker-src blob:/);
	assert.match(CANVAS_CSP, /frame-src https:/);
	assert.match(CANVAS_CSP, /object-src 'none'/);
	assert.match(CANVAS_CSP, /form-action 'none'/);

	const main = fs.readFileSync(path.join(root, "electron/main.ts"), "utf8");
	assert.match(main, /contextIsolation:\s*true/);
	assert.match(main, /sandbox:\s*true/);
	assert.match(main, /nodeIntegration:\s*false/);
	assert.match(main, /relLower === "view\.html"/, "case-insensitive view.html CSP check");
	assert.match(main, /relLower === "design\.html"/, "case-insensitive design.html CSP check");
	assert.match(main, /relLower === "canvas\.html"/, "case-insensitive canvas.html CSP check");
	assert.match(main, /app:\/\/pine\/design\.html/, "page CSP allows design.html frame");
	assert.match(main, /app:\/\/pine\/canvas\.html/, "page CSP allows canvas.html frame");
	assert.match(main, /return pagePermits\(permission,/, "Electron permission handler delegates to pagePermits");

	const view = fs.readFileSync(path.join(root, "src/View.tsx"), "utf8");
	assert.match(view, /<iframe[^>]*src="view\.html"[^>]*sandbox="allow-scripts"/, "view iframe must be sandboxed with allow-scripts only");
	assert.doesNotMatch(view, /sandbox="[^"]*allow-same-origin/, "view iframe must never allow-same-origin");
	assert.doesNotMatch(view, /<iframe[^>]*src="view\.html"[^>]*allow=/, "view iframe must not delegate browser features");

	const design = fs.readFileSync(path.join(root, "src/Design.tsx"), "utf8");
	assert.match(design, /<iframe[\s\S]*?src="design\.html"[\s\S]*?sandbox="allow-scripts"/, "design iframe must be sandboxed with allow-scripts only");
	assert.doesNotMatch(design, /sandbox="[^"]*allow-same-origin/, "design iframe must never allow-same-origin");
	assert.doesNotMatch(design, /<iframe[\s\S]*?src="design\.html"[\s\S]*?allow=/, "design iframe must not delegate browser features");

	const canvas = fs.readFileSync(path.join(root, "src/Canvas.tsx"), "utf8");
	assert.match(canvas, /<iframe[\s\S]*?src="canvas\.html"[\s\S]*?sandbox="allow-scripts allow-modals allow-pointer-lock"/, "canvas iframe must stay opaque-origin sandboxed without allow-same-origin");
	assert.match(canvas, /<iframe[\s\S]*?src="design\.html"[\s\S]*?sandbox="allow-scripts"/, "shared design iframe in Canvas.tsx must stay sandboxed with allow-scripts only");
	assert.doesNotMatch(canvas, /sandbox="[^"]*allow-same-origin/, "canvas iframe must never allow-same-origin");
	assert.doesNotMatch(canvas, /<iframe[\s\S]*?src="(?:design|canvas)\.html"[\s\S]*?allow=/, "canvas iframe must not delegate browser features");

	const designChip = fs.readFileSync(path.join(root, "src/components/design-chip.tsx"), "utf8");
	assert.match(designChip, /<iframe[\s\S]*?src="design\.html"[\s\S]*?sandbox="allow-scripts"/, "design chip preview iframe must be sandboxed with allow-scripts only");
	assert.doesNotMatch(designChip, /sandbox="[^"]*allow-same-origin/, "design chip preview iframe must never allow-same-origin");
	assert.doesNotMatch(designChip, /<iframe[\s\S]*?src="design\.html"[\s\S]*?allow=/, "design chip preview iframe must not delegate browser features");

	const viteConfig = fs.readFileSync(path.join(root, "vite.config.ts"), "utf8");
	assert.match(viteConfig, /<meta http-equiv="Content-Security-Policy" content="\$\{DESIGN_CSP\}"/, "built design.html embeds DESIGN_CSP");
	assert.match(viteConfig, /<meta http-equiv="Content-Security-Policy" content="\$\{CANVAS_CSP\}"/, "built canvas.html embeds CANVAS_CSP");
	const mobileVite = fs.readFileSync(path.join(root, "../mobile/vite.config.ts"), "utf8");
	assert.match(mobileVite, /frame:\s*\[\`\$\{ORIGINS\[platform\]\.app\}\/design\.html\`,\s*\`\$\{ORIGINS\[platform\]\.app\}\/canvas\.html\`\]/, "mobile CSP allows only its own origin's design.html and canvas.html");
	const webVite = fs.readFileSync(path.join(root, "../web/vite.config.ts"), "utf8");
	assert.match(webVite, /pageCsp\(\{\s*media:\s*\[\],\s*frame:\s*\["'self'"\]\s*\}\)/, "web CSP restricts frames to 'self'");
});

test("pagePermits allows only safe main-frame and canvas.html permissions", () => {
	const base = { appWindow: true, isMainFrame: true, requestingUrl: "app://pine/", origin: "app://pine" };
	assert.equal(pagePermits("clipboard-sanitized-write", base), true);
	assert.equal(pagePermits("fullscreen", base), true);
	assert.equal(pagePermits("fullscreen", { ...base, requestingUrl: "app://pine/index.html#tab" }), true);

	// Sandboxed canvas.html subframe may request fullscreen and pointerLock only (for games/emulators/3D).
	const canvasSub = { appWindow: true, isMainFrame: false, requestingUrl: "app://pine/canvas.html", origin: "app://pine" };
	assert.equal(pagePermits("fullscreen", canvasSub), true);
	assert.equal(pagePermits("pointerLock", canvasSub), true);
	for (const refused of ["clipboard-sanitized-write", "clipboard-read", "media", "display-capture", "geolocation", "notifications", "openExternal", "fileSystem", "automatic-fullscreen"]) {
		assert.equal(pagePermits(refused, canvasSub), false, `${refused} must stay refused in canvas.html`);
	}

	// Other subframes (view.html, design.html), non-app windows (agent browser tabs), and other/missing origins are refused.
	for (const perm of ["clipboard-sanitized-write", "fullscreen", "pointerLock"]) {
		assert.equal(pagePermits(perm, { ...base, isMainFrame: false, requestingUrl: "app://pine/view.html" }), false, `${perm} must be refused in view.html`);
		assert.equal(pagePermits(perm, { ...base, isMainFrame: false, requestingUrl: "app://pine/design.html" }), false, `${perm} must be refused in design.html`);
		assert.equal(pagePermits(perm, { ...base, appWindow: false }), false, `${perm} must be refused in non-app windows`);
		assert.equal(pagePermits(perm, { ...base, requestingUrl: "https://example.com/" }), false, `${perm} must be refused on foreign origins`);
		assert.equal(pagePermits(perm, { ...base, requestingUrl: "" }), false, `${perm} must be refused with empty URL`);
		assert.equal(pagePermits(perm, { ...base, origin: "" }), false, `${perm} must be refused with empty origin`);
	}

	// Automatic fullscreen and all sensitive permissions remain refused even for the app's own main frame.
	for (const refused of ["automatic-fullscreen", "clipboard-read", "media", "display-capture", "geolocation", "notifications", "openExternal", "pointerLock", "fileSystem"]) {
		assert.equal(pagePermits(refused, base), false, `${refused} must always be refused`);
	}
});

test("MermaidBlock renders sanitized inert SVG images with strict Mermaid config and never injects HTML", () => {
	assert.equal(MERMAID_SECURITY_CONFIG.securityLevel, "strict");
	assert.equal(MERMAID_SECURITY_CONFIG.htmlLabels, false);
	assert.equal(MERMAID_SECURITY_CONFIG.suppressErrorRendering, true);
	assert.equal(MERMAID_SECURITY_CONFIG.secure.includes("securityLevel"), true);

	const src = fs.readFileSync(path.join(root, "src/components/mermaid-block.tsx"), "utf8");
	assert.doesNotMatch(src, /dangerouslySetInnerHTML/, "MermaidBlock must never inject SVG via dangerouslySetInnerHTML");
	assert.match(src, /prepareMermaidSource\(/, "MermaidBlock must sanitize diagram source before rendering");
	assert.match(src, /MERMAID_SECURITY_CONFIG/, "MermaidBlock must initialize Mermaid with MERMAID_SECURITY_CONFIG");
	assert.match(src, /sanitizeMermaidSvg\(/, "MermaidBlock must sanitize rendered SVG before creating image data URI");
	assert.match(src, /svgToDataUrl\(/, "MermaidBlock must render SVG through an inert data:image/svg+xml <img>");

	const stripped = prepareMermaidSource('%%{init:{"securityLevel":"loose"}}%%\nflowchart LR\nA-->B\nclick A "javascript:alert(1)"');
	assert.doesNotMatch(stripped, /securityLevel|javascript:|click/i);
	const cleanSvg = sanitizeMermaidSvg('<svg viewBox="0 0 10 10"><script>alert(1)</script><a href="https://evil.example"><text onclick="x()">ok</text></a></svg>');
	assert.ok(cleanSvg);
	assert.doesNotMatch(cleanSvg, /<script|evil\.example|onclick/i);
});

test("outbound share payload validation enforces http(s) URLs, safe filenames, and file/size caps", () => {
	assert.equal(isShareUrl("https://example.com/path?q=1"), true);
	assert.equal(isShareUrl("http://example.com"), true);
	for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "ftp://example.com/a", "not a url"]) {
		assert.equal(isShareUrl(bad), false, `must refuse non-http(s) share URL: ${bad}`);
	}

	assert.equal(cleanShareFileName("../../etc/passwd"), "passwd");
	assert.equal(cleanShareFileName("a/b\\c\0?.png"), "c_.png");
	assert.equal(cleanShareFileName("..."), "shared-file");

	assert.throws(() => validateSharePayload({}), /Nothing to share/);
	assert.throws(() => validateSharePayload({ url: "javascript:alert(1)" }), /Only http or https/);
	assert.throws(() => validateSharePayload({ filePaths: ["/tmp/a"] }, { allowFilePaths: false }), /cannot be shared/);
	assert.throws(() => validateSharePayload({ filePaths: ["bad\0path"] }, { allowFilePaths: true }), /Invalid file path/);
	assert.throws(
		() => validateSharePayload({ files: Array.from({ length: MAX_SHARE_FILES + 1 }, (_, i) => ({ name: `f${i}.txt`, mime: "text/plain", data: new Uint8Array([1]) })) }),
		/At most/,
	);
	assert.throws(
		() => validateSharePayload({ files: [{ name: "big.bin", mime: "application/octet-stream", data: new Uint8Array(MAX_SHARE_FILE_BYTES + 1) }] }),
		/limit/,
	);
	assert.throws(
		() => validateSharePayload({ download: { url: "/agents/main/message", name: "x.txt" } }),
		/Not an allowed download endpoint/,
	);

	const clean = validateSharePayload({
		title: "  Note  ",
		text: "Hello",
		url: "https://example.com",
		files: [{ name: "../dir/shot.png", mime: "", data: new Uint8Array([1, 2, 3]) }],
	});
	assert.equal(clean.title, "Note");
	assert.equal(clean.files?.[0]?.name, "shot.png");
	assert.equal(clean.files?.[0]?.mime, "image/png");
});

test("ViewState board task progress allows only numeric fields and strips label/unit free text", () => {
	const world = new World();
	world.setPlaces([{ id: "dev", main: true, color: "#4f8ef7", mode: "auto", description: "" }]);
	world.setBoards([
		{
			id: 1,
			scope: "local",
			agent: "dev",
			session: "main",
			name: "",
			counts: { open: 0, taken: 1, done: 0, failed: 0, blocked: 0, notes: 0 },
			runs: [],
			tasks: [
				{
					id: 7,
					state: "taken",
					after: [],
					holder: "dev",
					by: "owner",
					created: 1000,
					updated: 2000,
					notes: 0,
					outside: false,
					progress: { current: 42, total: 100, etaSec: 18, updatedAt: 3000, label: "SECRET LABEL", unit: "SECRET_UNIT" },
				},
			],
		},
	]);

	const state = viewStateOf(world, { colorOf: () => "#4f8ef7", holdings: new Map(), dark: true });
	const serialized = JSON.stringify(state);
	assert.ok(!serialized.includes("SECRET LABEL"), "label must never enter ViewState");
	assert.ok(!serialized.includes("SECRET_UNIT"), "unit must never enter ViewState");
	assert.deepEqual(state.boards[0].tasks[0].progress, { current: 42, total: 100, etaSec: 18 });
});

test("safeQuestionMediaPath & questionMediaKind allow local image/video/audio paths and block URLs, SVG, query strings, and control chars", () => {
	assert.equal(safeQuestionMediaPath("designs/hero.png"), "designs/hero.png");
	assert.equal(questionMediaKind("designs/hero.png"), "image");
	assert.equal(safeQuestionMediaPath("  frames/shot-1.webp  "), "frames/shot-1.webp");
	assert.equal(questionMediaKind("clips/intro.mp4"), "video");
	assert.equal(questionMediaKind("clips/cut.webm"), "video");
	assert.equal(questionMediaKind("takes/voice.wav"), "audio");
	assert.equal(questionMediaKind("takes/music.mp3"), "audio");
	assert.equal(questionMediaKind("takes/note.ogg"), "audio");
	for (const bad of [
		"https://evil.example/a.png",
		"http://127.0.0.1:8080/a.mp4",
		"//evil.example/a.wav",
		"data:image/png;base64,AAAA",
		"javascript:alert(1).png",
		"file:///etc/passwd.mp3",
		"diagram.svg",
		"shot.png?x=1",
		"shot.mp4#frag",
		"bad\x00.wav",
		"notes.txt",
	]) {
		assert.equal(safeQuestionMediaPath(bad), undefined, `must reject ${JSON.stringify(bad)}`);
		assert.equal(questionMediaKind(bad), undefined, `kind must reject ${JSON.stringify(bad)}`);
	}
});

test("safeLocalFilePath allows workspace-relative file links and rejects URLs, traversal, absolute paths, and unsafe schemes", () => {
	assert.equal(safeLocalFilePath("exports/left.3mf"), "exports/left.3mf");
	assert.equal(safeLocalFilePath("./exports/left.3mf"), "exports/left.3mf");
	assert.equal(safeLocalFilePath("./a/./b/model.3mf"), "a/b/model.3mf");
	assert.equal(safeLocalFilePath("exports/left%20badge.3mf"), "exports/left badge.3mf");
	assert.equal(safeLocalFilePath("exports/left badge.3mf"), "exports/left badge.3mf");
	assert.equal(safeLocalFilePath("README.md"), "README.md");
	assert.equal(safeLocalFilePath("Makefile"), "Makefile");
	assert.equal(safeLocalFilePath("src/app.ts#L42"), "src/app.ts");
	assert.equal(safeLocalFilePath("exports/a..b.3mf"), "exports/a..b.3mf");
	assert.equal(safeLocalFilePath("exports/.env.example"), "exports/.env.example");

	for (const bad of [
		"",
		"   ",
		"#section",
		".",
		"./",
		"exports/",
		"exports//left.3mf",
		"https://example.com/a.3mf",
		"http://127.0.0.1:8080/a.3mf",
		"//evil.example/a.3mf",
		"file:///etc/passwd",
		"file://localhost/etc/passwd",
		"javascript:alert(1)",
		"java%73cript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"mailto:test@example.com",
		"vbscript:msgbox(1)",
		"/etc/passwd",
		"/Users/dev/secret.txt",
		"%2fetc%2fpasswd",
		"C:\\Windows\\win.ini",
		"C:/Windows/win.ini",
		"\\\\server\\share\\file.3mf",
		"exports\\left.3mf",
		"exports/a%5cb.3mf",
		"../secret.txt",
		"exports/../../etc/passwd",
		"exports/%2e%2e/secret.txt",
		"%2e%2e%2fsecret.txt",
		"./../secret.txt",
		"~",
		"~/Desktop/secret.txt",
		"exports/left.3mf?x=1",
		"exports/left.3mf%3fx=1",
		"exports/left\x00.3mf",
		"exports/left%00.3mf",
		"exports/left\n.3mf",
		"exports/%ZZ.3mf",
		"__pine_share__/ws-abc.png",
	]) {
		assert.equal(safeLocalFilePath(bad), undefined, `must reject ${JSON.stringify(bad)}`);
	}

	// CLEAN strips file: and data: links while preserving relative paths for Link validation.
	const sanitize = rehypeSanitize(CLEAN) as (tree: HastNode) => HastNode;
	const out = sanitize({
		type: "root",
		children: [
			{ type: "element", tagName: "a", properties: { href: "file:///etc/passwd" }, children: [{ type: "text", value: "file" }] },
			{ type: "element", tagName: "a", properties: { href: "data:text/html,hi" }, children: [{ type: "text", value: "data" }] },
			{ type: "element", tagName: "a", properties: { href: "exports/left.3mf" }, children: [{ type: "text", value: "badge" }] },
		],
	});
	const hrefs = (out.children ?? []).map((n) => n.properties?.href);
	assert.deepEqual(hrefs, [undefined, undefined, "exports/left.3mf"]);

	// Relative paths inside a previewed Markdown file resolve against its parent directory while still blocking root escape.
	assert.equal(parentDirOf("classes/01-was-ist-gnosis.md"), "classes");
	assert.equal(parentDirOf("a/b/c.md"), "a/b");
	assert.equal(parentDirOf("README.md"), undefined);

	assert.equal(safeLocalFilePath("01-was-ist-gnosis.md", "classes"), "classes/01-was-ist-gnosis.md");
	assert.equal(safeLocalFilePath("./images/01.jpg", "classes"), "classes/images/01.jpg");
	assert.equal(safeLocalFilePath("../AGENTS.md", "classes"), "AGENTS.md");
	assert.equal(safeLocalFilePath("../shared/doc.md", "a/b"), "a/shared/doc.md");
	assert.equal(safeLocalFilePath("../../etc/passwd", "classes"), undefined);
	assert.equal(safeLocalFilePath("sub/%2e%2e/secret.txt", "classes"), undefined);
	assert.equal(safeLocalFilePath("/etc/passwd", "classes"), undefined);
	assert.equal(safeLocalFilePath("a.md", "../outside"), undefined);
	assert.equal(safeLocalFilePath("desktop/src/sidebar/rows.stories.tsx", "/Users/dev/dev/pine"), undefined);

	assert.equal(safeToolFilePath("desktop/src/sidebar/rows.stories.tsx", "/Users/dev/dev/pine"), "desktop/src/sidebar/rows.stories.tsx");
	assert.equal(safeToolFilePath("./desktop/src/sidebar/rows.stories.tsx", "/Users/dev/dev/pine"), "desktop/src/sidebar/rows.stories.tsx");
	assert.equal(safeToolFilePath("/Users/dev/dev/pine/desktop/src/sidebar/rows.stories.tsx", "/Users/dev/dev/pine"), "desktop/src/sidebar/rows.stories.tsx");
	assert.equal(safeToolFilePath("/Users/dev/dev/pine/desktop/src/sidebar/rows.stories.tsx", "/Users/dev/dev/pine/"), "desktop/src/sidebar/rows.stories.tsx");
	assert.equal(safeToolFilePath("/Users/dev/dev/pine-other/rows.stories.tsx", "/Users/dev/dev/pine"), undefined);
	assert.equal(safeToolFilePath("/Users/dev/dev/pine/../secret.txt", "/Users/dev/dev/pine"), undefined);
	assert.equal(safeToolFilePath("/etc/passwd", "/Users/dev/dev/pine"), undefined);

	assert.equal(resolveMarkdownMediaPath("images/01-whiteboard.jpg", "classes"), "classes/images/01-whiteboard.jpg");
	assert.equal(resolveMarkdownMediaPath("./images/01.jpg", "classes"), "classes/images/01.jpg");
	assert.equal(resolveMarkdownMediaPath("../shared/pic.png", "classes"), "shared/pic.png");
	assert.equal(resolveMarkdownMediaPath("../../outside.png", "classes"), undefined);
	assert.equal(resolveMarkdownMediaPath("/Users/dev/pic.png", "classes"), "/Users/dev/pic.png");
	assert.equal(resolveMarkdownMediaPath("~/pic.png", "classes"), "~/pic.png");
	assert.equal(resolveMarkdownMediaPath("images/01.jpg"), "images/01.jpg");

	// Markdown gates local file links strictly to owner chats (never guest/shared views or OS openPath).
	const mdSrc = fs.readFileSync(path.join(root, "src/markdown.tsx"), "utf8");
	assert.match(mdSrc, /where\?\.localFiles && where\.agent && where\.session && !where\.shareId && !where\.guestShare \? safeLocalFilePath\(url, where\.baseDir\)/);
	assert.match(mdSrc, /const stableWhere = useMemo\([\s\S]*?folder: where\.folder,[\s\S]*?baseDir: where\.baseDir,[\s\S]*?home: where\.home,/);
	assert.match(mdSrc, /store\.openCodeFile\(where\.agent, where\.session, file\)/);
	assert.doesNotMatch(mdSrc, /openPath/);

	// Rule 8: link clicks (including modifier-click when default is "browser") never bypass localAddress via "inPine".
	const linkHandlersMatch = mdSrc.match(/function linkHandlers\([\s\S]*?\n\}/);
	assert.ok(linkHandlersMatch, "linkHandlers exists in markdown.tsx");
	assert.match(linkHandlersMatch[0], /store\.openLink\(agent,\s*where\.session,\s*url,\s*"click"\)/);
	assert.doesNotMatch(linkHandlersMatch[0], /"inPine"/);

	const liveShareSrc = fs.readFileSync(path.join(root, "src/LiveShareTab.tsx"), "utf8");
	assert.doesNotMatch(liveShareSrc, /localFiles/);
	const guestSrc = fs.readFileSync(path.join(root, "src/GuestConversation.tsx"), "utf8");
	assert.doesNotMatch(guestSrc, /localFiles/);
});
