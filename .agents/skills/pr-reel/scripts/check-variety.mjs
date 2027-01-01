#!/usr/bin/env node
// Generic anti-repetition cooldown checker for Pine PR reels.
// Works across ANY creative parameter (look, device, brand, formFactor, theme, polarity,
// mode, camera, lighting, surface, backdrop, or any custom key recorded in history).
//
// Studio backdrop, lighting & camera optical parameters (direction, palette, look, surface, lighting, backdrop, camera)
// are scoped PER RELEASE when --release <vX.Y.Z> (or candidate.release) is provided:
//   - Within the same release: all reels MUST reuse the same direction, studio backdrop, chromatic
//     palette, studio lighting profile, and camera+lens optical profile for visual homogeneity (cameraMove stays per-reel).
//   - Across releases: the studio backdrop, chromatic palette family, lighting profile, and camera profile MUST rotate
//     between releases, with cooldown measured in releases (so two consecutive releases never land in
//     the same hue wedge such as warm ochre followed by warm travertine, or repeat the same lighting rig or camera kit).
//
// Usage:
//   node check-variety.mjs --history <state-or-perf.json> [--history <file2>] [--release v0.90.0] [--look basalt] --show
//   node check-variety.mjs --history <state-or-perf.json> --release v0.90.0 [--surfaces mobile,tablet,desktop] --candidate '{"mode":"3d","look":"...","lighting":"...","device":"...","theme":"..."}'
//   node check-variety.mjs --history <state-or-perf.json> --candidate-file brief.json
//
// Exits 0 when valid (or --show), 1 when any parameter violates its cooldown, release lock, look compatibility, or device mix.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { loadBrand } from "./brand.mjs";
import { MODELS } from "./ensure-model.mjs";

const META_KEYS = new Set([
	"pr",
	"slug",
	"release",
	"date",
	"at",
	"createdAt",
	"updatedAt",
	"postedAt",
	"url",
	"gist",
	"gistId",
	"gistRev",
	"gistUrl",
	"mp4",
	"mp4Url",
	"gif",
	"gifUrl",
	"engine",
	"posts",
	"metrics",
	"notes",
	"reason",
	"experiment",
	"hypothesis",
	"status",
	"title",
	"credits",
	"credit",
	"duration",
	"durationSec",
	"id",
	"retired",
	"retiredAt",
	"retiredBy",
	"retiredReason",
	"refilmedAt",
	"refilmedBy",
	"refilmedCommit",
	"reconciledThroughSha",
	"files",
]);

// Parameters locked within a release and rotated/cooled down per release (when --release is set).
const DEFAULT_RELEASE_SCOPED_PARAMS = new Set([
	"direction",
	"palette",
	"look",
	"surface",
	"lighting",
	"backdrop",
	"camera",
]);

// Canonical iconic camera+lens optical profiles from device-reel (physical sensor/lens/DoF/glare/vignette/grain; never changes camera motion).
export const CANONICAL_CAMERAS = [
	"alexa35-master-macro",
	"hasselblad-xcd-120-macro",
	"leica-apo-75",
	"cooke-s4-vision3",
];

// Canonical studio lighting profiles from device-reel (physical rig geometry, key/fill/rim/cyclorama, AgX exposure; never changes camera motion or lens optics).
export const CANONICAL_LIGHTING = [
	"layered-gradient-scrim",
	"darkfield-rim-hero",
	"swiss-industrial-tabletop",
	"architectural-chiaroscuro",
	"north-window-editorial",
];

const CANONICAL_CAMERAS_SET = new Set(CANONICAL_CAMERAS.map((v) => v.toLowerCase()));
const CANONICAL_LIGHTING_SET = new Set(CANONICAL_LIGHTING.map((v) => v.toLowerCase()));

// Fallback lighting incompatibility by look polarity when @pmndre/brand look.json does not declare lighting.allowedProfiles.
const POLARITY_DISALLOWED_LIGHTING = {
	dark: new Set(["swiss-industrial-tabletop"]),
	light: new Set(["darkfield-rim-hero"]),
};

const KNOWN_LOOK_POLARITIES = {
	dark: "dark",
	basalt: "dark",
	slate: "dark",
	light: "light",
	alabaster: "light",
	paper: "light",
};

// Canonical brand baseline palette (exempt from cross-release chromatic cooldown).
export const BRAND_PALETTE = "pmndre";
const BRAND_PALETTE_SET = new Set(["pmndre", "pmndre-mtb"]);

// Canonical opt-in architectural studio chromatic families (spaced across the color wheel).
export const CANONICAL_PALETTES = [
	"warm-ochre",
	"nordic-blue",
	"sage-mineral",
	"dusty-rose",
	"teal-ceramic",
	"lavender-stone",
	"olive-brass",
	"cool-concrete",
];

// Keyword-based palette inference for historical or unlabeled looks/backdrops (ordered specific -> broad).
const PALETTE_PATTERNS = [
	["lavender-stone", /\b(lavender|lilac|violet|amethyst|wisteria|periwinkle|plum|mauve)\b/i],
	["dusty-rose", /\b(dusty-rose|rosewood|rose|blush|burgundy|oxblood|coral|clay-pink)\b/i],
	["teal-ceramic", /\b(teal|verdigris|patina|seafoam|lagoon|turquoise|cyan|celadon)\b/i],
	["nordic-blue", /\b(nordic-blue|fjord|glacier|denim|cerulean|cobalt|indigo|mineral-blue|steel-blue|slate-blue)\b/i],
	["sage-mineral", /\b(sage|eucalyptus|moss|fern|jade|mint)\b/i],
	["olive-brass", /\b(olive|pistachio|lichen|chartreuse|khaki)\b/i],
	["cool-concrete", /\b(concrete|cement|basalt|graphite|pewter|stone-grey|cool-concrete)\b/i],
	[
		"warm-ochre",
		/\b(warm-ochre|ochre|travertine|terracotta|sandstone|sand|limestone|limewash|maple|oak|birch|ash|amber|honey|linen|cream|beige|espresso|walnut)\b/i,
	],
];

/** Infers a canonical chromatic palette family from explicit `palette` or studio look/backdrop/lighting slugs. */
export function inferPalette(raw) {
	if (!raw || typeof raw !== "object") return null;
	if (raw.palette && String(raw.palette).trim()) {
		const explicit = norm(raw.palette);
		if (explicit !== "none" && explicit !== "n/a") return explicit;
	}
	const primaryText = [raw.look, raw.backdrop, raw.lighting].filter(Boolean).join(" ");
	for (const [family, re] of PALETTE_PATTERNS) {
		if (re.test(primaryText)) return family;
	}
	const fallbackText = [raw.surface].filter(Boolean).join(" ");
	for (const [family, re] of PALETTE_PATTERNS) {
		if (re.test(fallbackText)) return family;
	}
	return null;
}

// Canonical device classes for per-release balancing (start releases on mobile, then pan across tablet & desktop).
export const CANONICAL_DEVICE_CLASSES = ["mobile", "tablet", "desktop"];

const FORM_FACTOR_TO_DEVICE_CLASS = {
	phone: "mobile",
	foldable: "mobile",
	mobile: "mobile",
	tablet: "tablet",
	laptop: "desktop",
	display: "desktop",
	desktop: "desktop",
};

/** Infers the canonical device class ("mobile" | "tablet" | "desktop") from a record's device/formFactor. */
export function inferDeviceClass(raw) {
	if (!raw || typeof raw !== "object") return null;
	if (raw.deviceClass && String(raw.deviceClass).trim()) {
		const mapped = FORM_FACTOR_TO_DEVICE_CLASS[norm(raw.deviceClass)];
		if (mapped) return mapped;
	}
	if (raw.formFactor && String(raw.formFactor).trim()) {
		const mapped = FORM_FACTOR_TO_DEVICE_CLASS[norm(raw.formFactor)];
		if (mapped) return mapped;
	}
	if (raw.device && String(raw.device).trim()) {
		const model = MODELS[raw.device] ?? MODELS[norm(raw.device)];
		if (model?.category) {
			return FORM_FACTOR_TO_DEVICE_CLASS[norm(model.category)] ?? null;
		}
	}
	return null;
}

// Default cooldown windows:
// - For release-scoped studio keys (when --release is set): measured in number of prior RELEASES.
// - For per-reel keys (device, theme, brand, formFactor, cameraMove, etc.): measured in prior REELS.
const DEFAULT_COOLDOWN = 3;
const DEFAULT_COOLDOWNS = {
	// Locked across all reels of the same release, but allowed across consecutive releases (intentional brand identity).
	direction: 0,
	palette: 4,
	// 4 canonical @pmndre/brand looks (slate, paper, basalt, alabaster); 3-release cooldown rotates cleanly across all 4 without deadlocking.
	look: 3,
	surface: 3,
	backdrop: 3,
	// Locked per release across the 5 canonical studio lighting profiles (4 allowed per look polarity); 2-release cooldown rotates cleanly without blocking.
	lighting: 2,
	// Locked per release across the 4 iconic camera+lens optical profiles; 2-release cooldown rotates cleanly without blocking.
	camera: 2,
	device: 4,
	theme: 4,
	brand: 2,
	// Only 2 desktop form factors exist (laptop/display); cooldown 1 alternates them without blocking desktop PRs.
	formFactor: 1,
	// Balanced per release via releaseDeviceMix rather than a hard cross-reel cooldown.
	deviceClass: 0,
};

// Low-cardinality parameters use max consecutive streak instead of a long value ban.
const STREAK_LIMITS = {
	// Dark themes are preferred by default; only cap consecutive light themes.
	polarity: { light: 2, dark: Infinity, default: 2 },
	// Never run two 2D reels back-to-back, but never force a multi-pane 3D showcase into 2D.
	mode: { "2d": 1, "3d": Infinity, default: 2 },
};

const LIGHT_THEME_RE = /(light|latte|dawn|day|paper|snow|ivory|cream|solarized-light)/i;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i;

const norm = (v) => String(v).trim().toLowerCase();

function extractLookSlug(lookSpec) {
	if (!lookSpec || !String(lookSpec).trim()) return null;
	const raw = String(lookSpec).trim();
	if (!raw.startsWith(".") && !raw.startsWith("/") && !raw.startsWith("~/") && raw.includes("/")) {
		const parts = raw.split("/").filter(Boolean);
		return parts[parts.length - 1] ?? raw;
	}
	return raw;
}

/**
 * Resolves allowed canonical lighting profiles for a given look (or polarity keyword).
 * Reads `look.lighting.allowedProfiles` from `@pmndre/brand` via `brand.mjs` when present,
 * falling back cleanly by look polarity (`dark`/`basalt`/`slate` disallows `swiss-industrial-tabletop`;
 * `light`/`alabaster`/`paper` disallows `darkfield-rim-hero`).
 */
export function resolveAllowedLightingForLook(lookSpec, { brandDir = null } = {}) {
	if (!lookSpec || !String(lookSpec).trim()) return null;
	const raw = String(lookSpec).trim();
	const slugOrSpec = extractLookSlug(raw);
	const nSpec = norm(slugOrSpec);

	let lookObj = null;
	if (nSpec !== "dark" && nSpec !== "light") {
		try {
			const brand = loadBrand(brandDir);
			lookObj = brand.resolveLook(slugOrSpec, { rootDir: brand.brandDir, strict: false });
		} catch (err) {
			if (brandDir) throw err;
		}
	}

	const explicitAllowed = lookObj?.lighting?.allowedProfiles ?? lookObj?.manifest?.lighting?.allowedProfiles;
	if (Array.isArray(explicitAllowed) && explicitAllowed.length > 0) {
		const allowedSet = new Set(explicitAllowed.map(norm));
		const allowedProfiles = CANONICAL_LIGHTING.filter((p) => allowedSet.has(norm(p)));
		return {
			look: lookObj.slug ?? slugOrSpec,
			polarity: lookObj.polarity ? norm(lookObj.polarity) : null,
			allowedProfiles: allowedProfiles.length > 0 ? allowedProfiles : explicitAllowed.map((p) => String(p).trim()),
			source: "brand",
		};
	}

	const polarity = lookObj?.polarity ? norm(lookObj.polarity) : (KNOWN_LOOK_POLARITIES[nSpec] ?? null);
	if (!polarity || !(polarity in POLARITY_DISALLOWED_LIGHTING)) return null;

	const disallowed = POLARITY_DISALLOWED_LIGHTING[polarity];
	return {
		look: lookObj?.slug ?? slugOrSpec,
		polarity,
		allowedProfiles: CANONICAL_LIGHTING.filter((p) => !disallowed.has(norm(p))),
		source: "polarity-fallback",
	};
}

function parseSemver(rel) {
	const m = SEMVER_RE.exec(String(rel ?? "").trim());
	if (!m) return null;
	return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareReleaseOrder(a, b) {
	const sa = parseSemver(a.release);
	const sb = parseSemver(b.release);
	if (sa && sb) {
		for (let i = 0; i < 3; i++) {
			if (sa[i] !== sb[i]) return sa[i] - sb[i];
		}
		return a.order - b.order;
	}
	if (sa && !sb) return 1;
	if (!sa && sb) return -1;
	return a.order - b.order;
}

function attachRelease(target, release) {
	if (!release) return target;
	const clean = String(release).trim();
	if (!clean) return target;
	Object.defineProperty(target, "_release", {
		value: clean,
		writable: true,
		enumerable: false,
		configurable: true,
	});
	return target;
}

const VALID_REEL_MODES = new Set(["3d", "2d"]);
const VALID_AUDIO_MODES = new Set(["auto", "none", "capture", "sfx", "capture+sfx"]);
const VALID_WALLPAPER_SOURCES = new Set(["auto", "generate", "system", "library", "solid"]);

/**
 * Formats a canonical, strictly validated `/pr-reel` command string from a
 * candidate/brief/state record. Only emits real `SKILL.md` flags and omits
 * defaults (`palette=pmndre`, `resolution=1920x1080`, `fps=60`, `audio=auto`,
 * and direction-default `wallpaperSource`). Ignores pseudo-flags (`release`,
 * `brand`, `formFactor`, `polarity`, `surface`, `backdrop`, `engine`,
 * `samples`, `cameraMove`, `duration`, descriptive audio labels).
 */
export function formatPrReelCommand(raw, { pr = null, brandDir = null } = {}) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const src = raw.style && typeof raw.style === "object" ? { ...raw, ...raw.style } : raw;
	const parts = ["/pr-reel"];

	const prVal = String(pr ?? src.pr ?? "").trim().replace(/^#/, "");
	if (prVal && /^\d+$/.test(prVal)) parts.push("--pr", prVal);

	const rawDir = String(src.direction ?? "").trim();
	const rawLook = String(src.look ?? "").trim();
	let resolvedDirSlug = rawDir;
	if (rawDir) {
		if (rawDir.includes("/")) {
			parts.push("--direction", rawDir);
			resolvedDirSlug = rawDir.split("/")[0];
		} else if (rawLook) {
			parts.push("--direction", `${rawDir}/${rawLook}`);
		} else {
			parts.push("--direction", rawDir);
		}
	} else if (rawLook) {
		parts.push("--look", rawLook);
	}

	const lighting = norm(src.lighting ?? "");
	if (lighting && CANONICAL_LIGHTING_SET.has(lighting)) parts.push("--lighting", lighting);

	const camera = norm(src.camera ?? "");
	if (camera && CANONICAL_CAMERAS_SET.has(camera)) parts.push("--camera", camera);

	const mode = norm(src.mode ?? "");
	if (mode && VALID_REEL_MODES.has(mode)) parts.push("--mode", mode);

	const device = String(src.device ?? "").trim();
	if (device) parts.push("--device", device);

	const theme = String(src.theme ?? "").trim();
	if (theme) parts.push("--theme", theme);

	const palette = norm(src.palette ?? "");
	if (palette && palette !== BRAND_PALETTE && palette !== "auto") {
		parts.push("--palette", palette);
	}

	const wpSource = norm(src.wallpaperSource ?? src["wallpaper-source"] ?? "");
	if (wpSource && VALID_WALLPAPER_SOURCES.has(wpSource) && wpSource !== "auto") {
		let dirDefaultWp = null;
		if (resolvedDirSlug) {
			try {
				const brand = loadBrand(brandDir);
				const resolved = brand.resolveDirection(resolvedDirSlug, { rootDir: brand.brandDir, strict: false });
				dirDefaultWp = norm(resolved?.wallpaper?.source ?? resolved?.reel?.wallpaper?.source ?? "");
			} catch {
				// brand unavailable; keep explicit non-auto wallpaperSource
			}
		}
		if (wpSource !== dirDefaultWp) parts.push("--wallpaper-source", wpSource);
	}

	const resolution = String(src.resolution ?? "").trim();
	if (resolution && /^\d+x\d+$/i.test(resolution) && resolution.toLowerCase() !== "1920x1080") {
		parts.push("--resolution", resolution.toLowerCase());
	}

	const fpsNum = Number(src.fps);
	if (Number.isFinite(fpsNum) && fpsNum > 0 && fpsNum !== 60) {
		parts.push("--fps", String(Math.round(fpsNum)));
	}

	const audio = norm(src.audio ?? "");
	if (audio && VALID_AUDIO_MODES.has(audio) && audio !== "auto") {
		parts.push("--audio", audio);
	}

	return parts.length > 1 ? parts.join(" ") : null;
}

/** Extracts a flat creative-parameter map from a history or candidate record. */
export function extractParams(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const src = raw.style && typeof raw.style === "object" ? { ...raw, ...raw.style } : raw;
	const params = {};
	for (const [key, val] of Object.entries(src)) {
		if (key.startsWith("_") || META_KEYS.has(key)) continue;
		if (val === null || val === undefined || val === "") continue;
		if (typeof val === "object") continue;
		const s = String(val).trim();
		if (!s || norm(s) === "none" || norm(s) === "n/a") continue;
		params[key] = typeof val === "boolean" ? String(val) : s;
	}
	// Derive brand, formFactor & deviceClass from device catalog when not explicitly stored.
	if (params.device) {
		const model = MODELS[params.device] ?? MODELS[norm(params.device)];
		if (model) {
			if (!params.brand && model.brand) params.brand = model.brand;
			if (!params.formFactor && model.category) params.formFactor = model.category;
		}
	}
	const inferredClass = inferDeviceClass(params);
	if (inferredClass) params.deviceClass = inferredClass;
	// Derive light/dark polarity from theme name when not explicitly stored.
	if (params.theme && !params.polarity) {
		params.polarity = LIGHT_THEME_RE.test(params.theme) ? "light" : "dark";
	}
	// Derive chromatic studio palette family from explicit `palette` or studio look/backdrop/lighting slugs.
	if (!params.palette && (params.look || params.backdrop || params.lighting)) {
		const inferred = inferPalette(params);
		if (inferred) params.palette = inferred;
	}
	const rel = src.release ?? raw.release;
	if (rel) attachRelease(params, rel);
	return params;
}

/** Loads history entries from state, performance DB, or plain array. */
export function loadHistory(paths, { ignorePrs = [] } = {}) {
	const ignored = new Set(Array.from(ignorePrs, (p) => String(p).trim()).filter(Boolean));
	const retiredPrs = new Set();
	const entries = [];
	const seenByPr = new Map();
	for (const file of paths) {
		if (!fs.existsSync(file)) continue;
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.processedPrs) {
			for (const [prKey, info] of Object.entries(parsed.processedPrs)) {
				if (info && typeof info === "object" && (norm(info.status) === "retired" || info.retired === true)) {
					retiredPrs.add(String(prKey));
				}
			}
		}
		const list = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed.recentStyles)
				? parsed.recentStyles
				: Array.isArray(parsed.reels)
					? parsed.reels
					: [];
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			const prKey = item.pr != null ? String(item.pr) : null;
			const isRetired = norm(item.status) === "retired" || item.retired === true;
			if (isRetired) {
				if (prKey) retiredPrs.add(prKey);
				continue;
			}
			if (prKey && (ignored.has(prKey) || retiredPrs.has(prKey))) continue;
			const extracted = extractParams(item);
			if (prKey) {
				Object.defineProperty(extracted, "_pr", {
					value: prKey,
					writable: true,
					enumerable: false,
					configurable: true,
				});
			}
			if (prKey && seenByPr.has(prKey)) {
				// Merge extra params from secondary file without duplicating the slot.
				const idx = seenByPr.get(prKey);
				const prevRel = entries[idx]._release;
				entries[idx] = { ...entries[idx], ...extracted };
				attachRelease(entries[idx], extracted._release ?? prevRel);
				Object.defineProperty(entries[idx], "_pr", {
					value: prKey,
					writable: true,
					enumerable: false,
					configurable: true,
				});
			} else {
				if (prKey) seenByPr.set(prKey, entries.length);
				entries.push(extracted);
			}
		}
	}
	return retiredPrs.size === 0 ? entries : entries.filter((e) => !e._pr || !retiredPrs.has(e._pr));
}

/** Groups prior history values of `key` by release (oldest release -> newest release). */
function groupValuesByRelease(history, key, excludeRelease = null) {
	const byRel = new Map();
	let order = 0;
	for (const entry of history) {
		const val = entry[key];
		if (val === undefined) continue;
		const rel = entry._release;
		if (excludeRelease && rel && norm(rel) === norm(excludeRelease)) continue;
		const relKey = rel ? `rel:${norm(rel)}` : `slot:${order}`;
		let bucket = byRel.get(relKey);
		if (!bucket) {
			bucket = { release: rel ?? null, order: order++, values: new Map() };
			byRel.set(relKey, bucket);
		}
		bucket.values.set(norm(val), val);
	}
	return [...byRel.values()].sort(compareReleaseOrder);
}

/** Evaluates per-release mobile/tablet/desktop device mix and recommends the next class. */
export function evaluateReleaseDeviceMix(history, targetRelease, supportedSurfaces = null) {
	if (!targetRelease) return null;
	const sameRelease = history.filter((h) => h._release && norm(h._release) === norm(targetRelease));
	const counts = { mobile: 0, tablet: 0, desktop: 0 };
	let lastClass = null;
	for (const entry of sameRelease) {
		const cls = entry.deviceClass ?? inferDeviceClass(entry);
		if (cls && cls in counts) {
			counts[cls]++;
			lastClass = cls;
		}
	}
	const firstReelOfRelease = sameRelease.length === 0;
	const missing = CANONICAL_DEVICE_CLASSES.filter((c) => counts[c] === 0);
	const present = CANONICAL_DEVICE_CLASSES.filter((c) => counts[c] > 0).sort((a, b) => {
		if (counts[a] !== counts[b]) return counts[a] - counts[b];
		if (lastClass && a === lastClass && b !== lastClass) return 1;
		if (lastClass && b === lastClass && a !== lastClass) return -1;
		return CANONICAL_DEVICE_CLASSES.indexOf(a) - CANONICAL_DEVICE_CLASSES.indexOf(b);
	});
	const recommendedNext = [...missing, ...present];
	let normalizedSurfaces = null;
	if (Array.isArray(supportedSurfaces) && supportedSurfaces.length > 0) {
		const seen = new Set();
		for (const s of supportedSurfaces) {
			const mapped = FORM_FACTOR_TO_DEVICE_CLASS[norm(s)];
			if (mapped) seen.add(mapped);
		}
		if (seen.size > 0) {
			normalizedSurfaces = CANONICAL_DEVICE_CLASSES.filter((c) => seen.has(c));
		}
	}
	return {
		counts,
		firstReelOfRelease,
		lastClass,
		missing,
		recommendedNext,
		...(normalizedSurfaces
			? {
					supportedSurfaces: normalizedSurfaces,
					recommendedForSurfaces: recommendedNext.filter((c) => normalizedSurfaces.includes(c)),
				}
			: {}),
	};
}

/** Evaluates cooldowns, streaks, release locks, and per-release device mix generically across every parameter key. */
export function evaluateVariety(history, candidate = null, overrides = {}) {
	const cooldowns = { ...DEFAULT_COOLDOWNS, ...overrides.cooldowns };
	const defaultCooldown = overrides.defaultCooldown ?? DEFAULT_COOLDOWN;
	const releaseScoped = new Set(overrides.releaseScopedParams ?? DEFAULT_RELEASE_SCOPED_PARAMS);
	const targetRelease = overrides.release ?? candidate?._release ?? null;
	const supportedSurfaces = overrides.surfaces ?? null;
	const brandDir = overrides.brandDir ?? null;
	const releaseDeviceMix = evaluateReleaseDeviceMix(history, targetRelease, supportedSurfaces);

	const allKeys = new Set();
	for (const entry of history) {
		for (const k of Object.keys(entry)) allKeys.add(k);
	}
	if (candidate) {
		for (const k of Object.keys(candidate)) allKeys.add(k);
	}

	const blockedByParam = {};
	const blockedByReleaseParam = {};
	const lockedByRelease = {};
	const streakByParam = {};

	for (const key of [...allKeys].sort()) {
		// Release-scoped studio/backdrop parameters when a target release is specified.
		if (targetRelease && releaseScoped.has(key)) {
			const sameReleaseVals = history
				.filter((h) => h._release && norm(h._release) === norm(targetRelease) && h[key] !== undefined)
				.map((h) => h[key]);
			if (sameReleaseVals.length > 0) {
				lockedByRelease[key] = sameReleaseVals[0];
				continue;
			}
			const windowSize = cooldowns[key] ?? defaultCooldown;
			if (windowSize <= 0) continue;
			const priorReleases = groupValuesByRelease(history, key, targetRelease);
			const recentReleases = priorReleases.slice(-windowSize);
			const seen = new Map();
			for (const bucket of recentReleases) {
				for (const [nk, origVal] of bucket.values.entries()) {
					if (key === "palette" && BRAND_PALETTE_SET.has(nk)) continue;
					seen.set(nk, origVal);
				}
			}
			if (seen.size > 0) {
				blockedByParam[key] = [...seen.values()];
				blockedByReleaseParam[key] = {
					cooldownReleases: windowSize,
					values: [...seen.values()],
				};
			}
			continue;
		}

		const values = history.map((h) => h[key]).filter((v) => v !== undefined);
		if (values.length === 0) continue;

		if (key in STREAK_LIMITS) {
			const last = values[values.length - 1];
			let streak = 0;
			for (let i = values.length - 1; i >= 0 && norm(values[i]) === norm(last); i--) {
				streak++;
			}
			const limits = STREAK_LIMITS[key];
			const maxStreak = limits[norm(last)] ?? limits.default;
			streakByParam[key] = {
				last,
				streak,
				maxStreak,
				blocked: streak >= maxStreak ? [last] : [],
			};
			if (streak >= maxStreak) blockedByParam[key] = [last];
			continue;
		}

		const windowSize = cooldowns[key] ?? defaultCooldown;
		if (windowSize <= 0) continue;
		const recent = values.slice(-windowSize);
		const seen = new Map();
		for (let i = 0; i < recent.length; i++) {
			seen.set(norm(recent[i]), recent[i]);
		}
		blockedByParam[key] = [...seen.values()];
	}

	const effectiveLook = candidate?.look ?? overrides.look ?? lockedByRelease.look ?? null;
	const lookLightingRule = resolveAllowedLightingForLook(effectiveLook, { brandDir });

	const violations = [];
	if (candidate) {
		// Require a palette whenever a release-scoped studio candidate is checked (canonical "pmndre" default, or an off-cooldown chromatic family).
		if (
			targetRelease &&
			releaseScoped.has("palette") &&
			(candidate.look || candidate.backdrop) &&
			!candidate.palette
		) {
			violations.push({
				param: "palette",
				value: null,
				rule: "required for release-scoped studio",
				reason: `missing palette for release ${targetRelease}; set "palette" to "${BRAND_PALETTE}" (default brand palette) or an off-cooldown chromatic family (${CANONICAL_PALETTES.join(", ")})`,
			});
		}
		for (const [key, val] of Object.entries(candidate)) {
			const nVal = norm(val);

			if (key === "lighting") {
				if (!CANONICAL_LIGHTING_SET.has(nVal)) {
					violations.push({
						param: "lighting",
						value: val,
						rule: "canonical lighting profile",
						allowed: CANONICAL_LIGHTING,
						reason: `unknown lighting profile "${val}"; expected one of: ${CANONICAL_LIGHTING.join(", ")}`,
					});
					continue;
				}
				if (lookLightingRule && !lookLightingRule.allowedProfiles.some((p) => norm(p) === nVal)) {
					violations.push({
						param: "lighting",
						value: val,
						rule: `compatible with look "${lookLightingRule.look}"`,
						look: lookLightingRule.look,
						...(lookLightingRule.polarity ? { lookPolarity: lookLightingRule.polarity } : {}),
						allowed: lookLightingRule.allowedProfiles,
						reason: `lighting profile "${val}" is not compatible with look "${lookLightingRule.look}"${lookLightingRule.polarity ? ` (${lookLightingRule.polarity})` : ""}; allowed: ${lookLightingRule.allowedProfiles.join(", ")}`,
					});
				}
			}

			// Release-scoped studio/backdrop enforcement
			if (targetRelease && releaseScoped.has(key)) {
				if (key in lockedByRelease) {
					const required = lockedByRelease[key];
					if (nVal !== norm(required)) {
						violations.push({
							param: key,
							value: val,
							rule: `locked for release ${targetRelease}`,
							required,
							reason: `release ${targetRelease} already uses ${key} "${required}"; reuse it across all reels in this release for visual homogeneity`,
						});
					}
					continue;
				}
				const windowSize = cooldowns[key] ?? defaultCooldown;
				if (windowSize <= 0) continue;
				if (key === "palette" && BRAND_PALETTE_SET.has(nVal)) continue;
				const recentReleases = groupValuesByRelease(history, key, targetRelease).slice(-windowSize);
				let matchIdx = -1;
				for (let i = recentReleases.length - 1; i >= 0; i--) {
					if (recentReleases[i].values.has(nVal)) {
						matchIdx = i;
						break;
					}
				}
				if (matchIdx !== -1) {
					const releasesAgo = recentReleases.length - matchIdx;
					const waitMore = windowSize - releasesAgo + 1;
					const relLabel = recentReleases[matchIdx].release ? ` (${recentReleases[matchIdx].release})` : "";
					violations.push({
						param: key,
						value: val,
						rule: `cooldown ${windowSize} release(s)`,
						releasesAgo,
						reason: `"${val}" was used ${releasesAgo} release(s) ago${relLabel} (cooldown ${windowSize} releases; wait ${waitMore} more or pick a fresh ${key} for ${targetRelease})`,
					});
				}
				continue;
			}

			if (key in STREAK_LIMITS) {
				const info = streakByParam[key];
				if (info && norm(info.last) === nVal && info.streak >= info.maxStreak) {
					violations.push({
						param: key,
						value: val,
						rule: `max streak ${info.maxStreak}`,
						reason: `"${val}" already used ${info.streak} times in a row (max ${info.maxStreak})`,
					});
				}
				continue;
			}
			const windowSize = cooldowns[key] ?? defaultCooldown;
			if (windowSize <= 0) continue;
			const recentValues = history
				.map((h) => h[key])
				.filter((v) => v !== undefined)
				.slice(-windowSize);
			const matchIndex = recentValues.map(norm).lastIndexOf(nVal);
			if (matchIndex !== -1) {
				const reelsAgo = recentValues.length - matchIndex;
				const waitMore = windowSize - reelsAgo + 1;
				violations.push({
					param: key,
					value: val,
					rule: `cooldown ${windowSize}`,
					reelsAgo,
					reason:
						key === "look"
							? `"${val}" was used ${reelsAgo} reel(s) ago (cooldown ${windowSize}; wait ${waitMore} more or author a fresh custom look)`
							: `"${val}" was used ${reelsAgo} reel(s) ago (cooldown ${windowSize}; wait ${waitMore} more)`,
				});
			}
		}
		// Enforce per-release mobile/tablet/desktop mix when --surfaces is specified.
		if (releaseDeviceMix?.supportedSurfaces && candidate.deviceClass) {
			const allowed = releaseDeviceMix.supportedSurfaces;
			const candClass = candidate.deviceClass;
			const { counts, firstReelOfRelease, recommendedForSurfaces } = releaseDeviceMix;
			const missingEligible = allowed.filter((c) => counts[c] === 0);
			if (!allowed.includes(candClass)) {
				violations.push({
					param: "deviceClass",
					value: candClass,
					rule: `allowed surfaces (${allowed.join(", ")})`,
					reason: `deviceClass "${candClass}" is not in supported surfaces (${allowed.join(", ")})`,
				});
			} else if ((firstReelOfRelease || counts.mobile === 0) && allowed.includes("mobile") && candClass !== "mobile") {
				violations.push({
					param: "deviceClass",
					value: candClass,
					rule: `start release ${targetRelease} on mobile`,
					recommended: "mobile",
					reason: firstReelOfRelease
						? `first reel of release ${targetRelease} should start on mobile when supported (allowed surfaces: ${allowed.join(", ")})`
						: `release ${targetRelease} still has 0 mobile reels; prioritize mobile next when supported (current counts: mobile=${counts.mobile}, tablet=${counts.tablet}, desktop=${counts.desktop})`,
				});
			} else if (missingEligible.length > 0 && !missingEligible.includes(candClass)) {
				violations.push({
					param: "deviceClass",
					value: candClass,
					rule: "per-release mobile/tablet/desktop mix",
					recommended: recommendedForSurfaces[0],
					reason: `release ${targetRelease} is still missing ${missingEligible.join("/")} in its device mix (recommended next: ${recommendedForSurfaces[0]}; current counts: mobile=${counts.mobile}, tablet=${counts.tablet}, desktop=${counts.desktop})`,
				});
			} else if (allowed.length > 1) {
				const minCount = Math.min(...allowed.map((c) => counts[c]));
				if (counts[candClass] > minCount) {
					const underRepresented = allowed.filter((c) => counts[c] === minCount);
					violations.push({
						param: "deviceClass",
						value: candClass,
						rule: "balanced per-release device mix",
						recommended: recommendedForSurfaces[0],
						reason: `release ${targetRelease} device mix would become unbalanced (${candClass}=${counts[candClass] + 1} while ${underRepresented.join("/")}=${minCount}); pick ${recommendedForSurfaces[0]}`,
					});
				}
			}
		}
	}

	const blockedPalettes = new Set((blockedByParam.palette ?? []).map(norm));
	const availablePalettes = lockedByRelease.palette
		? [lockedByRelease.palette]
		: CANONICAL_PALETTES.filter((p) => !blockedPalettes.has(norm(p)));

	const blockedCameras = new Set((blockedByParam.camera ?? []).map(norm));
	const availableCameras = lockedByRelease.camera
		? [lockedByRelease.camera]
		: CANONICAL_CAMERAS.filter((c) => !blockedCameras.has(norm(c)));

	const blockedLighting = new Set((blockedByParam.lighting ?? []).map(norm));
	const offCooldownLighting = lockedByRelease.lighting
		? [lockedByRelease.lighting]
		: CANONICAL_LIGHTING.filter((l) => !blockedLighting.has(norm(l)));
	const availableLighting = lockedByRelease.lighting
		? [lockedByRelease.lighting]
		: lookLightingRule
			? offCooldownLighting.filter((l) => lookLightingRule.allowedProfiles.some((p) => norm(p) === norm(l)))
			: offCooldownLighting;
	const availableLightingByPolarity = {
		dark: offCooldownLighting.filter((l) => !POLARITY_DISALLOWED_LIGHTING.dark.has(norm(l))),
		light: offCooldownLighting.filter((l) => !POLARITY_DISALLOWED_LIGHTING.light.has(norm(l))),
	};

	return {
		ok: violations.length === 0,
		historyCount: history.length,
		targetRelease,
		defaultCooldown,
		lockedByRelease,
		availablePalettes,
		availableCameras,
		availableLighting,
		availableLightingByPolarity,
		...(lookLightingRule
			? {
					lightingLookFilter: {
						look: lookLightingRule.look,
						polarity: lookLightingRule.polarity,
						allowedProfiles: lookLightingRule.allowedProfiles,
						source: lookLightingRule.source,
					},
				}
			: {}),
		...(releaseDeviceMix ? { releaseDeviceMix } : {}),
		...(candidate || overrides.rawCandidate
			? {
					command: formatPrReelCommand(overrides.rawCandidate ?? candidate, {
						pr: overrides.pr ?? null,
						brandDir: overrides.brandDir ?? null,
					}),
				}
			: {}),
		blockedByParam,
		blockedByReleaseParam,
		streakByParam,
		violations,
	};
}

function parseCli(argv) {
	const historyPaths = [];
	const ignorePrs = [];
	let candidateJson = null;
	let candidateFile = null;
	let pr = null;
	let release = null;
	let look = null;
	let brandDir = null;
	let surfaces = null;
	let show = false;
	let defaultCooldown = DEFAULT_COOLDOWN;
	let cooldowns = {};
	let releaseScopedParams = null;

	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--history" && argv[i + 1]) historyPaths.push(argv[++i]);
		else if (a === "--ignore-pr" && argv[i + 1]) {
			for (const p of argv[++i].split(",")) {
				const clean = p.trim().replace(/^#/, "");
				if (clean) ignorePrs.push(clean);
			}
		} else if (a === "--candidate" && argv[i + 1]) candidateJson = argv[++i];
		else if (a === "--candidate-file" && argv[i + 1]) candidateFile = argv[++i];
		else if (a === "--pr" && argv[i + 1]) pr = argv[++i];
		else if (a === "--release" && argv[i + 1]) release = argv[++i];
		else if (a === "--look" && argv[i + 1]) look = argv[++i];
		else if (a === "--brand-dir" && argv[i + 1]) brandDir = argv[++i];
		else if (a === "--surfaces" && argv[i + 1]) {
			surfaces = argv[++i]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (a === "--cooldowns" && argv[i + 1]) cooldowns = JSON.parse(argv[++i]);
		else if (a === "--default-cooldown" && argv[i + 1]) defaultCooldown = Number(argv[++i]);
		else if (a === "--release-params" && argv[i + 1]) {
			releaseScopedParams = argv[++i]
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (a === "--show") show = true;
		else if (a === "--help" || a === "-h") {
			console.log(
				"Usage:\n" +
					"  node check-variety.mjs --history <file.json> [--history <file2.json>] [--release v0.90.0] [--look basalt] [--surfaces mobile,tablet,desktop] [--ignore-pr 511] --show\n" +
					"  node check-variety.mjs --history <file.json> --release v0.90.0 [--pr 605] [--surfaces mobile,tablet,desktop] [--ignore-pr 511] --candidate '<json>'\n" +
					"  node check-variety.mjs --history <file.json> --candidate-file <brief.json>\n" +
					"Optional: --pr <N> --look <slug> --brand-dir <path> --surfaces mobile,tablet,desktop --ignore-pr <N[,M]> --cooldowns '{\"palette\":4,\"look\":3,\"lighting\":2,\"camera\":2}' --default-cooldown 3 --release-params direction,palette,look,surface,lighting,backdrop,camera",
			);
			process.exit(0);
		}
	}
	return {
		historyPaths,
		ignorePrs,
		candidateJson,
		candidateFile,
		pr,
		release,
		look,
		brandDir,
		surfaces,
		show,
		defaultCooldown,
		cooldowns,
		releaseScopedParams,
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const opts = parseCli(process.argv.slice(2));
	if (opts.historyPaths.length === 0) {
		console.error("Error: pass at least one --history <file.json>");
		process.exit(2);
	}
	const history = loadHistory(opts.historyPaths, { ignorePrs: opts.ignorePrs });
	let rawCandidate = null;
	let candidate = null;
	if (opts.candidateJson) {
		rawCandidate = JSON.parse(opts.candidateJson);
		candidate = extractParams(rawCandidate);
	} else if (opts.candidateFile) {
		rawCandidate = JSON.parse(fs.readFileSync(opts.candidateFile, "utf8"));
		candidate = extractParams(rawCandidate);
	}
	const result = evaluateVariety(history, candidate, {
		pr: opts.pr,
		rawCandidate,
		release: opts.release,
		look: opts.look,
		brandDir: opts.brandDir,
		surfaces: opts.surfaces,
		cooldowns: opts.cooldowns,
		defaultCooldown: opts.defaultCooldown,
		releaseScopedParams: opts.releaseScopedParams ?? undefined,
	});
	console.log(JSON.stringify(result, null, 2));
	if (!opts.show && candidate && !result.ok) process.exit(1);
}
