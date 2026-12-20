#!/usr/bin/env node
// Resolves a 3D device model (.glb) for Pine PR reels:
//   1. --model <path>, PINE_REEL_DEVICE_GLB, or PINE_REEL_LAPTOP_GLB (local override)
//   2. --device <id> (defaults to "macbook-pro-16"; run --list to inspect all 15 devices)
//   3. Cached <repo>/.scratch/reel-assets/<filename> (SHA-256 verified)
//   4. One-time download from the pinned public GitHub Gist into .scratch/reel-assets/
//
// Prints JSON: { id, category, brand, name, path, source, screenMaterial, ..., credit }
// so brief.json can include attribution and Blender scripts can target the screen cleanly.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CATALOG_GIST_RAW =
	"https://gist.githubusercontent.com/abernier/f2adf3d72308682afeda587ac777f6b6/raw/1e89adfd62d85b7a7542d84b0325a2b5445c71d0";
const CATALOG_GIST_RAW_V2 =
	"https://gist.githubusercontent.com/abernier/f2adf3d72308682afeda587ac777f6b6/raw/e5bb88a3b864984992d6c6d9d5a6b6870dd30f2d";

export const MODELS = {
	"macbook-pro-16": {
		id: "macbook-pro-16",
		category: "laptop",
		brand: "Apple",
		name: 'MacBook Pro 16" Silver',
		filename: "macbook_pro_16_silver.glb",
		url: "https://gist.githubusercontent.com/abernier/c1bc9531349f80f7edc43731b548a14f/raw/35d45c164d3000306c101539e99d77c91750829a/macbook_pro_16_silver.glb",
		sha256: "465afde85a2786d0de5d3818038536206e46c76467688eff883372f96c270abb",
		nonCommercial: false,
		credit: {
			asset: "Macbook pro 16 silver (GLB)",
			author: "sugcx (https://sketchfab.com/sugcx)",
			source: "https://sketchfab.com/3d-models/macbook-pro-16-silver-3a53a9dba68f45a48f4fd216fb43ca02",
			licence: "CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"lenovo-thinkpad-t14": {
		id: "lenovo-thinkpad-t14",
		category: "laptop",
		brand: "Lenovo",
		name: "Lenovo ThinkPad T14",
		filename: "lenovo_thinkpad_t14.glb",
		url: `${CATALOG_GIST_RAW}/lenovo_thinkpad_t14.glb`,
		sha256: "4eb91d4f1fe70bb4366ca0f7f15236bc2f1b1afe6ec58564e41603d3c08c5cae",
		screenMaterial: "Screen",
		nonCommercial: true,
		credit: {
			asset: "Lenovo ThinkPad T14 (GLB)",
			author: "ke1ebra (https://sketchfab.com/ke1ebra)",
			source: "https://sketchfab.com/3d-models/lenovo-thinkpad-t14-web3d-product-viz-522caac6c29c4ef69acad0bef18ef8b3",
			licence: "CC-BY-NC-4.0 (https://creativecommons.org/licenses/by-nc/4.0/)",
		},
	},
	"dell-xps-laptop": {
		id: "dell-xps-laptop",
		category: "laptop",
		brand: "Dell",
		name: "Dell XPS Laptop",
		filename: "dell_xps_laptop.glb",
		url: `${CATALOG_GIST_RAW}/dell_xps_laptop.glb`,
		sha256: "8049f69d2988049f13ca8f8200ec30c03f6cdfd9179254b7b0d6612e1cbc114b",
		screenMaterial: "wallpeper",
		nonCommercial: false,
		credit: {
			asset: "Laptop (Dell XPS) (GLB)",
			author: "LagzDesign (https://sketchfab.com/LagzDesign)",
			source: "https://sketchfab.com/3d-models/laptop-dell-xps-8dfab66738b84ebd886da3de58fbef28",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"iphone-17-pro": {
		id: "iphone-17-pro",
		category: "phone",
		brand: "Apple",
		name: "iPhone 17 Pro",
		filename: "iphone_17_pro.glb",
		url: `${CATALOG_GIST_RAW}/iphone_17_pro.glb`,
		sha256: "067aa5c62388b90259dc8ae7af5867c339410fc97e6ae986ba62cde4a2926ad8",
		screenMaterial: "OLED",
		nonCommercial: false,
		credit: {
			asset: "iPhone 17 Pro (GLB)",
			author: "Ranguel (https://sketchfab.com/Ranguel)",
			source: "https://sketchfab.com/3d-models/iphone-17-pro-4541aa8a28324b33a2baaf81d263aaec",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"galaxy-s25-ultra": {
		id: "galaxy-s25-ultra",
		category: "phone",
		brand: "Samsung",
		name: "Samsung Galaxy S25 Ultra",
		filename: "galaxy_s25_ultra.glb",
		url: `${CATALOG_GIST_RAW}/galaxy_s25_ultra.glb`,
		sha256: "481b0e6087d571e461164eb029acd842e421dab26fb1a3d4823a9cd791507960",
		screenMaterial: "Display_ActiveArea",
		nonCommercial: false,
		credit: {
			asset: "Samsung Galaxy S25 Ultra (GLB)",
			author: "vmmaniac (https://sketchfab.com/vmmaniac)",
			source: "https://sketchfab.com/3d-models/samsung-galaxy-s25-ultra-9cdcd5cff5e9496e88820d306acf4455",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"google-pixel-9-pro": {
		id: "google-pixel-9-pro",
		category: "phone",
		brand: "Google",
		name: "Google Pixel 9 Pro",
		filename: "google_pixel_9_pro.glb",
		url: `${CATALOG_GIST_RAW_V2}/google_pixel_9_pro.glb`,
		sha256: "a973ab25df7e3f85d35978b679caa8f912888bcf744cdb27c2a3a6d7bd8eb2ca",
		screenMaterial: "Glass.001",
		screenMesh: "Touch Screen",
		hideMesh: "Screen Emission",
		nonCommercial: false,
		credit: {
			asset: "Google Pixel 9 Pro (GLB)",
			author: "Seatla Morake (BlenderKit)",
			source: "https://www.blenderkit.com/asset-gallery-detail/f2a6e277-dd5c-4d77-bfe9-23ca86575e07/",
			licence: "Royalty Free (BlenderKit)",
		},
	},
	"google-pixel-7-pro": {
		id: "google-pixel-7-pro",
		category: "phone",
		brand: "Google",
		name: "Google Pixel 7 Pro",
		filename: "google_pixel_7_pro.glb",
		url: `${CATALOG_GIST_RAW}/google_pixel_7_pro.glb`,
		sha256: "f9067453946671a05b213331c2d1e778fc7f40a5591fa35a3418ee231f28715f",
		screenMaterial: "Material.002",
		screenMesh: "Object_20",
		nonCommercial: false,
		credit: {
			asset: "Google Pixel 7 Pro (GLB)",
			author: "Imaginequad (https://sketchfab.com/Imaginequad)",
			source: "https://sketchfab.com/3d-models/google-pixel-7-pro-3d5d6ad9b86c462f94bf1d0b08295b30",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"galaxy-z-fold-7": {
		id: "galaxy-z-fold-7",
		category: "foldable",
		brand: "Samsung",
		name: "Samsung Galaxy Z Fold 7",
		filename: "galaxy_z_fold_7.glb",
		url: `${CATALOG_GIST_RAW}/galaxy_z_fold_7.glb`,
		sha256: "2281bc137d0747c51edef91b7d95dce6088dbbf2922a3afd103b205376ad7730",
		screenMaterial: "Screen",
		outerScreenMaterial: "Screen.001",
		nonCommercial: true,
		credit: {
			asset: "SAMSUNG Galaxy Z Fold 7 (GLB)",
			author: "zhe_kan (https://sketchfab.com/zhe_kan)",
			source: "https://sketchfab.com/3d-models/samsung-galaxy-z-fold-7-3ed34c07bd254af4a43ed39017508f05",
			licence: "CC-BY-NC-SA-4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/)",
		},
	},
	"galaxy-z-flip-7": {
		id: "galaxy-z-flip-7",
		category: "foldable",
		brand: "Samsung",
		name: "Samsung Galaxy Z Flip 7",
		filename: "galaxy_z_flip_7.glb",
		url: `${CATALOG_GIST_RAW}/galaxy_z_flip_7.glb`,
		sha256: "62433bd37307c392eeae5cd230eb13c75f8bfc43f1d71fab00b53a0fefd443bd",
		screenMaterial: "Screen",
		outerScreenMaterial: "Screen back",
		nonCommercial: true,
		credit: {
			asset: "SAMSUNG Galaxy Z Flip 7 (GLB)",
			author: "zhe_kan (https://sketchfab.com/zhe_kan)",
			source: "https://sketchfab.com/3d-models/samsung-galaxy-z-flip-7-9253a979bd8c473498013c00b3f28fca",
			licence: "CC-BY-NC-SA-4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/)",
		},
	},
	"ipad-pro-13-m4": {
		id: "ipad-pro-13-m4",
		category: "tablet",
		brand: "Apple",
		name: 'iPad Pro 13" M4 Silver',
		filename: "ipad_pro_13_m4_silver.glb",
		url: `${CATALOG_GIST_RAW}/ipad_pro_13_m4_silver.glb`,
		sha256: "86be24becdc3162587352509d7366c857f31e3257abe33630cb2e043b79ae414",
		screenMaterial: "TqhTgVXhIEMfiTt",
		screenMesh: "snPzrtEiZOaNoBZ",
		nonCommercial: false,
		credit: {
			asset: "iPad Pro 13in Silver M4 (GLB)",
			author: "Polyman_3D (https://sketchfab.com/Polyman_3D)",
			source: "https://sketchfab.com/3d-models/ipad-pro-13in-silver-m4-8a113340443e49d3b905ab9f0b45efd6",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"galaxy-tab-s8-ultra": {
		id: "galaxy-tab-s8-ultra",
		category: "tablet",
		brand: "Samsung",
		name: "Samsung Galaxy Tab S8 Ultra",
		filename: "galaxy_tab_s8_ultra.glb",
		url: `${CATALOG_GIST_RAW}/galaxy_tab_s8_ultra.glb`,
		sha256: "89bbaa7bdc2c1ca86ec7622acb90cb115ff3103c1f3677f54fb7697e3025fe36",
		screenMaterial: "Wallpaper",
		nonCommercial: true,
		credit: {
			asset: "Galaxy Tab S8 Ultra (GLB)",
			author: "DatSketch (https://sketchfab.com/DatSketch)",
			source: "https://sketchfab.com/3d-models/galaxy-tab-s8-ultra-58228e3dc88743abb977d34717bb291e",
			licence: "CC-BY-NC-4.0 (https://creativecommons.org/licenses/by-nc/4.0/)",
		},
	},
	"samsung-odyssey-oled-g9": {
		id: "samsung-odyssey-oled-g9",
		category: "display",
		brand: "Samsung",
		name: 'Samsung Odyssey OLED G9 (49" 32:9)',
		filename: "samsung_odyssey_oled_g9.glb",
		url: `${CATALOG_GIST_RAW}/samsung_odyssey_oled_g9.glb`,
		sha256: "b31f032b0f8e8d18dc5fa5e8e2d0e9ef54ebd299b05a83050a2ea57e9121710e",
		screenMaterial: "Custom",
		screenMesh: "Object_24_Custom_0",
		nonCommercial: false,
		credit: {
			asset: "Samsung Odyssey OLED G9 (GLB)",
			author: "eltayerkebulan (https://sketchfab.com/eltayerkebulan)",
			source: "https://sketchfab.com/3d-models/samsung-odyssey-oled-g9-85967f0cc293466ca6f3016824835817",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"apple-pro-display-xdr": {
		id: "apple-pro-display-xdr",
		category: "display",
		brand: "Apple",
		name: 'Apple Pro Display XDR (32" 6K)',
		filename: "apple_pro_display_xdr.glb",
		url: `${CATALOG_GIST_RAW}/apple_pro_display_xdr.glb`,
		sha256: "e7412d139b024768fa3494cacdee1282949566f58b96663f5200c330db0b3250",
		screenMaterial: "XeZeLWSRqDmtPEC",
		screenMesh: "USjagBfuEQpHyxx",
		nonCommercial: false,
		credit: {
			asset: "Apple Pro Display XDR (GLB)",
			author: "Sketchfab CC-BY",
			source: "https://sketchfab.com/3d-models/apple-pro-display-xdr-7e92cfb7c84d41f886c7748be6c567da",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"apple-studio-display": {
		id: "apple-studio-display",
		category: "display",
		brand: "Apple",
		name: 'Apple Studio Display (27" 5K)',
		filename: "apple_studio_display.glb",
		url: `${CATALOG_GIST_RAW}/apple_studio_display.glb`,
		sha256: "5372ff7a335a20de6b47ab2da36684959107e07fecd11e8208919d6c86491b30",
		screenMaterial: "eiyvwciksFOahcg",
		screenMesh: "NYVmzMLiovxElXF",
		nonCommercial: false,
		credit: {
			asset: "Apple Studio Display (GLB)",
			author: "alboxer2000_ (https://sketchfab.com/alboxer2000_)",
			source: "https://sketchfab.com/3d-models/apple-studio-display-f56b9892c6b941168f64bc8323c98875",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
	"dell-ultrasharp": {
		id: "dell-ultrasharp",
		category: "display",
		brand: "Dell",
		name: "Dell UltraSharp Curved",
		filename: "dell_ultrasharp.glb",
		url: `${CATALOG_GIST_RAW}/dell_ultrasharp.glb`,
		sha256: "3d07014378f5a62eebecb46b3d2a05834c899b7dbb12ba5a9f8623a8bde43c80",
		screenMaterial: ".002",
		screenMesh: "Object_9",
		nonCommercial: false,
		credit: {
			asset: "DELL UltraSharp (GLB)",
			author: "snrnsrk5 (https://sketchfab.com/snrnsrk5)",
			source: "https://sketchfab.com/3d-models/dell-ultrasharp-951c40459085466895fece243ceee8b2",
			licence: "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
		},
	},
};

export const DEFAULT_MODEL = MODELS["macbook-pro-16"];

function sha256Of(filePath) {
	const hash = crypto.createHash("sha256");
	hash.update(fs.readFileSync(filePath));
	return hash.digest("hex");
}

function repoRoot() {
	return path.resolve(import.meta.dirname, "..", "..", "..", "..");
}

function formatResult(model, resolvedPath, source) {
	const out = {
		id: model.id,
		category: model.category,
		brand: model.brand,
		name: model.name,
		path: resolvedPath,
		source,
		nonCommercial: model.nonCommercial,
		credit: model.credit,
	};
	if (model.screenMaterial) out.screenMaterial = model.screenMaterial;
	if (model.screenMesh) out.screenMesh = model.screenMesh;
	if (model.outerScreenMaterial) out.outerScreenMaterial = model.outerScreenMaterial;
	if (model.animated) {
		out.animated = true;
		out.animation = model.animation;
	}
	return out;
}

async function main() {
	const args = process.argv.slice(2);

	if (args.includes("--list")) {
		const summary = Object.values(MODELS).map((m) => ({
			id: m.id,
			category: m.category,
			brand: m.brand,
			name: m.name,
			filename: m.filename,
			nonCommercial: m.nonCommercial,
			...(m.screenMaterial ? { screenMaterial: m.screenMaterial } : {}),
			...(m.animated ? { animated: true } : {}),
		}));
		console.log(JSON.stringify(summary, null, 2));
		return;
	}

	const modelFlagIdx = args.indexOf("--model");
	const explicit =
		(modelFlagIdx >= 0 ? args[modelFlagIdx + 1] : undefined) ??
		process.env.PINE_REEL_DEVICE_GLB ??
		process.env.PINE_REEL_LAPTOP_GLB;

	if (explicit) {
		const resolved = path.resolve(explicit);
		if (!fs.existsSync(resolved)) {
			console.error(`Model not found: ${resolved}`);
			process.exit(1);
		}
		console.log(JSON.stringify({ path: resolved, source: "override", credit: null }, null, 2));
		return;
	}

	const deviceFlagIdx = args.indexOf("--device");
	const deviceId = deviceFlagIdx >= 0 ? args[deviceFlagIdx + 1] : DEFAULT_MODEL.id;
	const model = MODELS[deviceId];
	if (!model) {
		console.error(`Unknown device "${deviceId}". Available: ${Object.keys(MODELS).join(", ")}`);
		process.exit(1);
	}

	const cacheDir = path.join(repoRoot(), ".scratch", "reel-assets");
	const target = path.join(cacheDir, model.filename);

	if (fs.existsSync(target) && sha256Of(target) === model.sha256) {
		console.log(JSON.stringify(formatResult(model, target, "cache"), null, 2));
		return;
	}

	fs.mkdirSync(cacheDir, { recursive: true });
	const res = await fetch(model.url);
	if (!res.ok) {
		console.error(
			`Failed to download ${model.filename} (${res.status} ${res.statusText}). Set PINE_REEL_DEVICE_GLB or use 2d mode.`,
		);
		process.exit(1);
	}
	const bytes = Buffer.from(await res.arrayBuffer());
	const actual = crypto.createHash("sha256").update(bytes).digest("hex");
	if (actual !== model.sha256) {
		console.error(`SHA-256 mismatch for ${model.filename}: expected ${model.sha256}, got ${actual}`);
		process.exit(1);
	}
	const tmp = `${target}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, bytes);
	fs.renameSync(tmp, target);
	console.log(JSON.stringify(formatResult(model, target, "downloaded"), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
}
