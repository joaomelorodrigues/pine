// Single source of truth for Pine's brand mark and every generated icon/splash asset across
// Desktop, Android, iOS, and the browser extension. Pure Node (zero external deps, deterministic).
//
//   npm run icons          regenerate every icon, splash, and Android vector drawable
//   npm run icons:check    verify disk assets + logo.tsx + tray.ts match the canonical mark
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");

// Canonical mark: top-right chevron of the wordmark P (docs/images/logo-light.svg) on an 800×800 grid.
export const MARK_GRID = 800;
export const MARK_PATH = "M560 0H280V240H560V520H800V0H560Z";
// Disjoint axis-aligned rectangles whose union equals MARK_PATH: [x0, y0, x1, y1] in 800×800 space.
export const MARK_PARTS = [
	[280, 0, 800, 240],
	[560, 240, 800, 520],
];
// Overlapping arm bounds used by desktop/electron/tray.ts inPineMark().
const TRAY_ARM_BOUNDS = [
	[280, 800, 0, 240],
	[560, 800, 0, 520],
];

// --- Pure-Node deterministic PNG + ICNS encoders ---

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, "ascii");
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	typeBuf.copy(out, 4);
	data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Encodes straight RGB (channels=3) or RGBA (channels=4) pixels into a deterministic PNG. */
function encodePng(width, height, pixels, channels) {
	const stride = width * channels;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		// Filter type 0 (None): fast and compresses solid/gradient scans well.
		raw[y * (stride + 1)] = 0;
		pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = channels === 4 ? 6 : 2; // RGBA or RGB
	const idat = zlib.deflateSync(raw, { level: 6 });
	return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

/** Wraps pre-encoded PNG buffers in a standard macOS `.icns` container (PNG icon types). */
function encodeIcns(pngBySize) {
	const entries = [
		["icp4", 16],
		["icp5", 32],
		["ic11", 32],
		["ic12", 64],
		["ic07", 128],
		["ic08", 256],
		["ic13", 256],
		["ic09", 512],
		["ic14", 512],
		["ic10", 1024],
	];
	const chunks = entries.map(([type, size]) => {
		const data = pngBySize.get(size);
		const buf = Buffer.alloc(8 + data.length);
		buf.write(type, 0, 4, "ascii");
		buf.writeUInt32BE(buf.length, 4);
		data.copy(buf, 8);
		return buf;
	});
	const total = 8 + chunks.reduce((n, c) => n + c.length, 0);
	const header = Buffer.alloc(8);
	header.write("icns", 0, 4, "ascii");
	header.writeUInt32BE(total, 4);
	return Buffer.concat([header, ...chunks]);
}

// --- Exact analytical + SDF rasterizers ---

/** Exact pixel coverage [0, 1] of the canonical mark placed at [ox, oy, ox+span, oy+span]. */
function markCoverage(px, py, ox, oy, span) {
	const scale = span / MARK_GRID;
	let cov = 0;
	for (const [rx0, ry0, rx1, ry1] of MARK_PARTS) {
		const x0 = ox + rx0 * scale;
		const x1 = ox + rx1 * scale;
		const dx = Math.min(px + 1, x1) - Math.max(px, x0);
		if (dx <= 0) continue;
		const y0 = oy + ry0 * scale;
		const y1 = oy + ry1 * scale;
		const dy = Math.min(py + 1, y1) - Math.max(py, y0);
		if (dy > 0) cov += dx * dy;
	}
	return cov > 1 ? 1 : cov;
}

/** Signed distance to a rounded square centered at (cx, cy) with half-extent `half` and corner radius `r`. */
function sdRoundedBox(x, y, cx, cy, half, r) {
	const qx = Math.abs(x - cx) - (half - r);
	const qy = Math.abs(y - cy) - (half - r);
	return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Renders a light-tile Pine icon: rounded square, circle, or full-bleed opaque square (iOS). */
function renderTile({ size, shape, padRatio = 0, radiusRatio = 0, borderOpacity = 0.08, markRatio }) {
	const channels = shape === "square" ? 3 : 4;
	const pixels = Buffer.alloc(size * size * channels);
	const pad = size * padRatio;
	const tile = size - 2 * pad;
	const half = tile / 2;
	const cx = size / 2;
	const cy = size / 2;
	const radius = tile * radiusRatio;
	const borderWidth = Math.max(1, size / 1024);
	const markSpan = tile * markRatio;
	const markOx = (size - markSpan) / 2;
	const markOy = (size - markSpan) / 2;
	const samples = 4;
	const invSamples = 1 / (samples * samples);

	for (let y = 0; y < size; y++) {
		const ty = Math.min(1, Math.max(0, (y + 0.5 - pad) / tile));
		const bgShade = 255 - 19 * ty; // #ffffff -> #ececec

		for (let x = 0; x < size; x++) {
			const idx = (y * size + x) * channels;
			if (shape === "square") {
				const cov = markCoverage(x, y, markOx, markOy, markSpan);
				const v = Math.round(bgShade * (1 - cov));
				pixels[idx] = v;
				pixels[idx + 1] = v;
				pixels[idx + 2] = v;
				continue;
			}

			const sdCenter = shape === "circle" ? Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - half : sdRoundedBox(x + 0.5, y + 0.5, cx, cy, half, radius);
			// Fast path: clearly outside the tile.
			if (sdCenter > 1.5) continue;

			// Fast path: clearly inside the tile and away from the border.
			if (sdCenter < -(borderWidth + 1.5)) {
				const cov = markCoverage(x, y, markOx, markOy, markSpan);
				const v = Math.round(bgShade * (1 - cov));
				pixels[idx] = v;
				pixels[idx + 1] = v;
				pixels[idx + 2] = v;
				pixels[idx + 3] = 255;
				continue;
			}

			// Border/edge zone: 4×4 supersampling for crisp anti-aliased rounded corners.
			let sumV = 0;
			let sumA = 0;
			for (let sy = 0; sy < samples; sy++) {
				const py = y + (sy + 0.5) / samples;
				const sty = Math.min(1, Math.max(0, (py - pad) / tile));
				const sBg = 255 - 19 * sty;
				for (let sx = 0; sx < samples; sx++) {
					const px = x + (sx + 0.5) / samples;
					const sd = shape === "circle" ? Math.hypot(px - cx, py - cy) - half : sdRoundedBox(px, py, cx, cy, half, radius);
					if (sd <= 0) {
						const shade = sd > -borderWidth ? sBg * (1 - borderOpacity) : sBg;
						sumV += shade;
						sumA += 1;
					}
				}
			}
			if (sumA > 0) {
				const v = Math.round(sumV / sumA);
				pixels[idx] = v;
				pixels[idx + 1] = v;
				pixels[idx + 2] = v;
				pixels[idx + 3] = Math.round(sumA * invSamples * 255);
			}
		}
	}
	return encodePng(size, size, pixels, channels);
}

/** Renders the canonical mark alone on a transparent RGBA canvas (Android adaptive foreground). */
function renderMarkLayer({ size, markRatio, color = [0, 0, 0] }) {
	const pixels = Buffer.alloc(size * size * 4);
	const span = size * markRatio;
	const ox = (size - span) / 2;
	const oy = (size - span) / 2;
	const xMin = Math.max(0, Math.floor(ox));
	const xMax = Math.min(size - 1, Math.ceil(ox + span));
	const yMin = Math.max(0, Math.floor(oy));
	const yMax = Math.min(size - 1, Math.ceil(oy + span));
	for (let y = yMin; y <= yMax; y++) {
		for (let x = xMin; x <= xMax; x++) {
			const cov = markCoverage(x, y, ox, oy, span);
			if (cov <= 0) continue;
			const idx = (y * size + x) * 4;
			pixels[idx] = color[0];
			pixels[idx + 1] = color[1];
			pixels[idx + 2] = color[2];
			pixels[idx + 3] = Math.round(cov * 255);
		}
	}
	return encodePng(size, size, pixels, 4);
}

/** Renders an opaque RGB splash screen with the canonical mark centered. */
function renderSplash({ width, height, bg, fg, markSize }) {
	const pixels = Buffer.alloc(width * height * 3);
	const row = Buffer.alloc(width * 3);
	for (let x = 0; x < width; x++) {
		row[x * 3] = bg[0];
		row[x * 3 + 1] = bg[1];
		row[x * 3 + 2] = bg[2];
	}
	for (let y = 0; y < height; y++) row.copy(pixels, y * width * 3);

	const ox = (width - markSize) / 2;
	const oy = (height - markSize) / 2;
	const xMin = Math.max(0, Math.floor(ox));
	const xMax = Math.min(width - 1, Math.ceil(ox + markSize));
	const yMin = Math.max(0, Math.floor(oy));
	const yMax = Math.min(height - 1, Math.ceil(oy + markSize));
	for (let y = yMin; y <= yMax; y++) {
		for (let x = xMin; x <= xMax; x++) {
			const cov = markCoverage(x, y, ox, oy, markSize);
			if (cov <= 0) continue;
			const idx = (y * width + x) * 3;
			pixels[idx] = Math.round(bg[0] * (1 - cov) + fg[0] * cov);
			pixels[idx + 1] = Math.round(bg[1] * (1 - cov) + fg[1] * cov);
			pixels[idx + 2] = Math.round(bg[2] * (1 - cov) + fg[2] * cov);
		}
	}
	return encodePng(width, height, pixels, 3);
}

// --- Android VectorDrawable & color XML generators ---

function androidPathData() {
	return MARK_PATH.replace(/^M(\d+)\s+(\d+)/, "M$1,$2");
}

function renderAndroidMonochromeXml() {
	return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/icons.mjs — Pine's chevron mark for themed icons: 44dp centred in the 108dp layer. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="32"
        android:translateY="32"
        android:scaleX="0.055"
        android:scaleY="0.055">
        <path android:fillColor="#FFFFFF" android:pathData="${androidPathData()}" />
    </group>
</vector>
`;
}

function renderAndroidStatXml() {
	return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/icons.mjs — Pine's chevron mark (24dp monochrome) for Android notification icons. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <group
        android:translateX="2"
        android:translateY="2"
        android:scaleX="0.025"
        android:scaleY="0.025">
        <path android:fillColor="#FFFFFF" android:pathData="${androidPathData()}" />
    </group>
</vector>
`;
}

function renderAndroidBackgroundXml() {
	return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/icons.mjs -->
<resources>
    <color name="ic_launcher_background">#FFFFFF</color>
</resources>
`;
}

// --- Asset manifest: every derived icon & splash across all platforms ---

function buildAssets() {
	const out = new Map();
	const put = (rel, data) => out.set(rel, typeof data === "string" ? Buffer.from(data, "utf8") : data);

	// 1. Desktop (macOS/Linux/Windows): 1024px PNG + multi-size ICNS.
	// Rounded square matches macOS icon grid: 824/1024 tile, rx=186/824, mark=464/824.
	const desktopOpts = {
		shape: "rounded",
		padRatio: 100 / 1024,
		radiusRatio: 186 / 824,
		borderOpacity: 0.08,
		markRatio: 464 / 824,
	};
	const desktopPngs = new Map();
	for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
		desktopPngs.set(size, renderTile({ ...desktopOpts, size }));
	}
	put("desktop/assets/icon.png", desktopPngs.get(1024));
	put("desktop/assets/icon.icns", encodeIcns(desktopPngs));

	// 2. Browser extension (Chrome/Brave/Edge): 16, 32, 48, 128px rounded light tiles.
	for (const size of [16, 32, 48, 128]) {
		put(
			`extension/icons/${size}.png`,
			renderTile({
				size,
				shape: "rounded",
				padRatio: 12 / 128,
				radiusRatio: 24 / 104,
				borderOpacity: size <= 32 ? 0.14 : 0.1,
				markRatio: 464 / 824,
			}),
		);
	}

	// 3. iOS: 1024px full-bleed opaque AppIcon (iOS applies the squircle mask) + dark splash.
	put(
		"mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png",
		renderTile({
			size: 1024,
			shape: "square",
			markRatio: 464 / 824,
		}),
	);
	put(
		"mobile/ios/App/App/Assets.xcassets/Splash.imageset/splash.png",
		renderSplash({
			width: 2732,
			height: 2732,
			bg: [14, 14, 14], // #0E0E0E — matches LaunchScreen.storyboard
			fg: [255, 255, 255],
			markSize: 280,
		}),
	);

	// 4. Android: adaptive foregrounds, legacy square/round launchers, vectors, background, splashes.
	const androidRes = "mobile/android/app/src/main/res";
	const androidDensities = [
		["mdpi", 48, 108],
		["hdpi", 72, 162],
		["xhdpi", 96, 216],
		["xxhdpi", 144, 324],
		["xxxhdpi", 192, 432],
	];
	for (const [density, launcherSize, fgSize] of androidDensities) {
		put(
			`${androidRes}/mipmap-${density}/ic_launcher.png`,
			renderTile({
				size: launcherSize,
				shape: "rounded",
				padRatio: 8 / 192,
				radiusRatio: 38 / 176,
				borderOpacity: 0.1,
				markRatio: 464 / 824,
			}),
		);
		put(
			`${androidRes}/mipmap-${density}/ic_launcher_round.png`,
			renderTile({
				size: launcherSize,
				shape: "circle",
				padRatio: 8 / 192,
				borderOpacity: 0.1,
				markRatio: 464 / 824,
			}),
		);
		put(
			`${androidRes}/mipmap-${density}/ic_launcher_foreground.png`,
			renderMarkLayer({
				size: fgSize,
				markRatio: 44 / 108, // 44dp inside 108dp adaptive canvas (matches ic_launcher_monochrome.xml)
				color: [0, 0, 0],
			}),
		);
	}
	// The watches: the same adaptive icon on Wear OS, the same full-bleed tile on the Apple Watch (it masks it round).
	const wearRes = "mobile/android/wear/src/main/res";
	put(`${wearRes}/mipmap-xxhdpi/ic_launcher_foreground.png`, renderMarkLayer({ size: 324, markRatio: 44 / 108, color: [0, 0, 0] }));
	put(`${wearRes}/values/ic_launcher_background.xml`, renderAndroidBackgroundXml());
	put(`${wearRes}/drawable/ic_launcher_monochrome.xml`, renderAndroidMonochromeXml());
	put("mobile/ios/App/PineWatch/Assets.xcassets/AppIcon.appiconset/AppIcon.png", renderTile({ size: 1024, shape: "square", markRatio: 464 / 824 }));

	put(`${androidRes}/values/ic_launcher_background.xml`, renderAndroidBackgroundXml());
	put(`${androidRes}/drawable/ic_launcher_monochrome.xml`, renderAndroidMonochromeXml());
	put(`${androidRes}/drawable/ic_stat_pine.xml`, renderAndroidStatXml());

	const androidSplashes = [
		["drawable/splash.png", 480, 320],
		["drawable-port-mdpi/splash.png", 320, 480],
		["drawable-port-hdpi/splash.png", 480, 800],
		["drawable-port-xhdpi/splash.png", 720, 1280],
		["drawable-port-xxhdpi/splash.png", 960, 1600],
		["drawable-port-xxxhdpi/splash.png", 1280, 1920],
		["drawable-land-mdpi/splash.png", 480, 320],
		["drawable-land-hdpi/splash.png", 800, 480],
		["drawable-land-xhdpi/splash.png", 1280, 720],
		["drawable-land-xxhdpi/splash.png", 1600, 960],
		["drawable-land-xxxhdpi/splash.png", 1920, 1280],
	];
	for (const [rel, width, height] of androidSplashes) {
		put(
			`${androidRes}/${rel}`,
			renderSplash({
				width,
				height,
				bg: [255, 255, 255],
				fg: [0, 0, 0],
				markSize: Math.round(Math.min(width, height) * 0.2),
			}),
		);
	}

	return out;
}

/** Checks that inline code copies of the mark (logo.tsx, tray.ts) stay in sync with MARK_PATH. */
function checkCodeCopies() {
	const errors = [];

	const logoRel = "desktop/src/components/logo.tsx";
	const logo = fs.readFileSync(path.join(ROOT, logoRel), "utf8");
	const svgMatch = logo.match(/<svg[\s\S]*?<\/svg>/);
	if (!svgMatch) {
		errors.push(`${logoRel}: missing <svg> element`);
	} else {
		const svg = svgMatch[0];
		const paths = [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map((m) => m[1]);
		if (paths.length !== 1 || paths[0] !== MARK_PATH || /<rect\b/.test(svg)) {
			errors.push(`${logoRel}: SVG mark differs from canonical MARK_PATH (${MARK_PATH})`);
		}
	}

	const trayRel = "desktop/electron/tray.ts";
	const tray = fs.readFileSync(path.join(ROOT, trayRel), "utf8");
	const fnMatch = tray.match(/function inPineMark\([\s\S]*?\n\}/);
	if (!fnMatch) {
		errors.push(`${trayRel}: missing inPineMark()`);
	} else {
		const bounds = [...fnMatch[0].matchAll(/gx >= (\d+) && gx <= (\d+) && gy >= (\d+) && gy <= (\d+)/g)].map((m) =>
			m.slice(1).map(Number),
		);
		if (JSON.stringify(bounds) !== JSON.stringify(TRAY_ARM_BOUNDS)) {
			errors.push(`${trayRel}: inPineMark() bounds differ from canonical mark (${JSON.stringify(TRAY_ARM_BOUNDS)})`);
		}
	}

	return errors;
}

function main() {
	const checkOnly = process.argv.includes("--check");
	const assets = buildAssets();

	if (checkOnly) {
		const drifted = [];
		for (const [rel, expected] of assets) {
			const full = path.join(ROOT, rel);
			if (!fs.existsSync(full) || !fs.readFileSync(full).equals(expected)) {
				drifted.push(rel);
			}
		}
		const codeErrors = checkCodeCopies();
		if (drifted.length > 0 || codeErrors.length > 0) {
			if (drifted.length > 0) {
				console.error(`Icon/splash assets out of sync with scripts/icons.mjs (${drifted.length} files):`);
				for (const rel of drifted) console.error(`  - ${rel}`);
				console.error("Run `npm run icons` to regenerate them.");
			}
			for (const err of codeErrors) console.error(`  - ${err}`);
			process.exit(1);
		}
		console.log(`icons:check ok (${assets.size} assets + logo.tsx + tray.ts in sync)`);
		return;
	}

	let written = 0;
	for (const [rel, data] of assets) {
		const full = path.join(ROOT, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		if (!fs.existsSync(full) || !fs.readFileSync(full).equals(data)) {
			fs.writeFileSync(full, data);
			written++;
		}
	}
	const codeErrors = checkCodeCopies();
	if (codeErrors.length > 0) {
		for (const err of codeErrors) console.error(`Warning: ${err}`);
		process.exit(1);
	}
	console.log(`icons: wrote ${written} of ${assets.size} assets across desktop, mobile (Android & iOS), and extension`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
