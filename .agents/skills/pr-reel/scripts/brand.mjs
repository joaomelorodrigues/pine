/**
 * Thin consumer bridge to `@pmndre/brand` (`pmndre/brand`).
 *
 * Eliminates any duplicated brand snapshot inside `pmndre/pine` while keeping
 * `package.json` / `npm ci` completely free of git dependencies:
 *   1. Explicit `--brand-dir` argument or `PINE_BRAND_DIR` env var
 *   2. Sibling local checkout (`~/code/pmndre/brand` or `<pine-repo>/../brand`)
 *   3. On-demand shallow cache under `~/.cache/pmndre-brand` (cloned once from
 *      `https://github.com/pmndre/brand.git` if no local checkout exists)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const CACHE_DIR = path.join(os.homedir(), ".cache", "pmndre-brand");
const BRAND_REPO_URL = process.env.PINE_BRAND_REPO || "https://github.com/pmndre/brand.git";

const req = createRequire(import.meta.url);
const moduleCache = new Map();

function expandHome(p) {
	if (typeof p === "string" && p.startsWith("~/")) {
		return path.join(os.homedir(), p.slice(2));
	}
	return p;
}

function isBrandRoot(dir) {
	return Boolean(
		dir &&
			fs.existsSync(path.join(dir, "index.mjs")) &&
			fs.existsSync(path.join(dir, "directions")) &&
			fs.existsSync(path.join(dir, "looks")),
	);
}

/**
 * Resolves the local `pmndre/brand` checkout directory (cloning a shallow cache
 * into `~/.cache/pmndre-brand` if no local checkout is found).
 */
export function resolveBrandDir(explicitBrandDir = null) {
	const explicit = explicitBrandDir || process.env.PINE_BRAND_DIR || null;
	if (explicit) {
		const resolved = path.resolve(expandHome(explicit));
		if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
			return resolved;
		}
		throw new Error(`--brand-dir not found: ${explicit}`);
	}

	const candidates = [
		path.resolve(REPO_ROOT, "..", "brand"),
		path.join(os.homedir(), "code", "pmndre", "brand"),
		CACHE_DIR,
	];
	for (const candidate of candidates) {
		if (isBrandRoot(candidate)) return candidate;
	}

	// Shallow-clone pmndre/brand into user cache once when no local checkout exists
	fs.mkdirSync(path.dirname(CACHE_DIR), { recursive: true });
	if (fs.existsSync(CACHE_DIR)) {
		fs.rmSync(CACHE_DIR, { recursive: true, force: true });
	}
	execFileSync("git", ["clone", "--depth", "1", BRAND_REPO_URL, CACHE_DIR], {
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 60_000,
	});
	if (!isBrandRoot(CACHE_DIR)) {
		throw new Error(
			`Cloned ${BRAND_REPO_URL} into ${CACHE_DIR}, but index.mjs / directions / looks were not found. Pass --brand-dir <path> to a local pmndre/brand checkout.`,
		);
	}
	return CACHE_DIR;
}

/**
 * Synchronously loads `@pmndre/brand/index.mjs` (Node >= 22 native require(esm)).
 * When `explicitBrandDir` is a minimal test fixture directory without `index.mjs`,
 * falls back to loading `index.mjs` from the canonical checkout while setting `rootDir`
 * to `explicitBrandDir` so overrides/fixtures keep working cleanly.
 */
export function loadBrand(explicitBrandDir = null) {
	const targetDir = resolveBrandDir(explicitBrandDir);
	let indexPath = path.join(targetDir, "index.mjs");
	if (!fs.existsSync(indexPath)) {
		const fallbackRoot = resolveBrandDir(null);
		indexPath = path.join(fallbackRoot, "index.mjs");
	}
	let mod = moduleCache.get(indexPath);
	if (!mod) {
		mod = req(indexPath);
		moduleCache.set(indexPath, mod);
	}
	return { brandDir: targetDir, ...mod };
}
