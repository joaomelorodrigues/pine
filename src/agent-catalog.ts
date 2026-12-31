// Decentralized Git and local directory agent/plugin catalogs.
//
// Reads Agent Plugins / Claude marketplace manifests (`marketplace.json`,
// `.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json`) from local
// folders or Git repositories cached under `<home>/cache/catalogs/<id>`, classifies
// entries into Pine agents (`dev.pmndre.pine`) vs standard third-party plugins, and
// installs them via `importAgentBundle()` or `attachPluginToAgent()` with zero code
// execution and strict symlink/path confinement.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	AGENT_PLUGIN_MCP_SCHEMA,
	AGENT_PLUGIN_SCHEMA,
	type AttachPluginResult,
	attachPluginToAgent,
	assertRelativePath,
	type BundleKind,
	type BundleProvenance,
	cloneGitBundle,
	collectBundleRequiredEnv,
	type ImportAgentResult,
	importAgentBundle,
	isBinaryBuffer,
	isGitSource,
	resolveConfined,
	SAFE_GIT_ARGS,
	scanBundleForHardcodedSecrets,
	scanTextForSecrets,
	tryGitHead,
	type ValidateAgentBundleOptions,
	validateAgentBundle,
} from "./agent-bundle.ts";
import {
	type ArdEntry,
	ardEntrySlug,
	assertSafeArdUrl,
	extractRemoteMcpFromCard,
	fetchArdUrl,
	inspectLocalArdCatalog,
	isArdCatalogSource,
	isArdMcpMediaType,
	isArdSkillMediaType,
	isInstallableArdMediaType,
	MAX_ARD_SKILL_BYTES,
	MEDIA_A2A_AGENT_CARD,
	MEDIA_AGENT_CARD,
	MEDIA_AGENT_PLUGINS_ZIP,
	resolveArdSkillFetchUrl,
	resolveRemoteArdCatalog,
	searchArdRegistry,
	unwrapArdSource,
} from "./ard-catalog.ts";
import { CATALOG_ID_RE, type CatalogFormat, type CatalogSourceConfig, type PineConfig } from "./config.ts";
import { editJson } from "./mcp-config.ts";
import { fetchToFile } from "./net.ts";
import { isInside, realish } from "./security.ts";
import { errText, expandHome } from "./util.ts";
import { extractZipToDir } from "./zip.ts";

const MAX_ARD_BUNDLE_BYTES = 25 * 1024 * 1024; // 25 MiB cap for downloaded ARD plugin zips

export const MARKETPLACE_PATHS = [
	"marketplace.json",
	".agents/plugins/marketplace.json",
	".claude-plugin/marketplace.json",
] as const;

const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const RESERVED_CATALOG_IDS = new Set(["p2p", "agents"]);

export class CatalogNotFoundError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CatalogNotFoundError";
	}
}

export type CatalogAuthor = string | { name?: string; email?: string; url?: string };

export interface CatalogPluginEntry {
	name: string;
	description?: string;
	version?: string;
	source: string;
	sourceType: "local" | "git" | "ard";
	/** Relative subdirectory inside an external git repository (`git-subdir` or `url` + `path`). */
	subpath?: string;
	/** Optional git branch/tag ref for external git plugin entries. */
	ref?: string;
	/** Optional pinned 40-char commit SHA for external git plugin entries. */
	sha?: string;
	/** Optional inline relative skill directories declared directly in `marketplace.json` (`strict: false`). */
	inlineSkills?: string[];
	kind: BundleKind;
	/** IANA media type for ARD / AI Catalog entries (e.g. `application/agent-plugins+zip`, `application/a2a-agent-card+json`). */
	mediaType?: string;
	/** Canonical ARD discovery URI (e.g. `urn:air:pmndre.dev:pine-social:plugin`). */
	identifier?: string;
	capabilities?: string[];
	representativeQueries?: string[];
	/** False for read-only discovery entries (A2A/registry/doc references) that cannot be installed. */
	installable?: boolean;
	tags?: string[];
	author?: CatalogAuthor;
	skills: string[];
	mcpServers: string[];
	requiredEnv: string[];
	commit?: string;
	error?: string;
}

export interface CatalogCacheSnapshot {
	manifestPath: string;
	catalogName?: string;
	catalogDescription?: string;
	commit?: string;
	refreshedAt: string;
	entries: CatalogPluginEntry[];
	warnings?: string[];
	truncated?: boolean;
	registryUrls?: string[];
}

export interface CatalogView extends CatalogSourceConfig {
	manifestPath?: string;
	catalogName?: string;
	catalogDescription?: string;
	commit?: string;
	refreshedAt?: string;
	error?: string;
	entries: CatalogPluginEntry[];
	warnings?: string[];
	truncated?: boolean;
	registryUrls?: string[];
}

export interface AddCatalogOptions {
	id?: string;
	name?: string;
	source: string;
	format?: CatalogFormat;
	enabled?: boolean;
	refresh?: boolean;
}

export interface ResolvedCatalogPlugin {
	catalog: CatalogSourceConfig;
	entry: CatalogPluginEntry;
	bundleSource: string;
	sourceType: "local" | "git" | "ard";
	kind: BundleKind;
	commit?: string;
	version?: string;
}

export type CatalogInstallMode = "agent" | "attach";

export interface InstallFromCatalogOptions {
	mode?: CatalogInstallMode;
	/** Target agent id for `mode: "agent"`. */
	id?: string;
	/** Target existing agent id for `mode: "attach"` (defaults to main agent). */
	agentId?: string;
	dryRun?: boolean;
	env?: Record<string, string>;
	onSecrets?: (values: string[]) => void;
}

export type CatalogInstallResult =
	| {
			mode: "agent";
			catalog: string;
			plugin: string;
			provenance: BundleProvenance;
			result: ImportAgentResult;
	  }
	| {
			mode: "attach";
			catalog: string;
			plugin: string;
			provenance: BundleProvenance;
			result: AttachPluginResult;
	  };

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** `<home>/cache/catalogs/<id>` (confined strictly under `<home>/cache/catalogs`). */
export function catalogCacheDir(cfg: Pick<PineConfig, "home">, id: string): string {
	if (!CATALOG_ID_RE.test(id) || Object.hasOwn(Object.prototype, id)) {
		throw new Error(`invalid catalog id "${id}"`);
	}
	const base = path.join(cfg.home, "cache", "catalogs");
	const dir = path.join(base, id);
	if (!isInside(realish(base), realish(dir))) {
		throw new Error(`catalog cache path escapes catalogs directory: "${id}"`);
	}
	return dir;
}

const catalogRepoDir = (cfg: Pick<PineConfig, "home">, id: string) => path.join(catalogCacheDir(cfg, id), "repo");
const catalogIndexFile = (cfg: Pick<PineConfig, "home">, id: string) => path.join(catalogCacheDir(cfg, id), "index.json");

function isBareGitRepo(dir: string): boolean {
	try {
		if (!fs.statSync(dir).isDirectory()) return false;
		if (fs.existsSync(path.join(dir, ".git"))) return false;
		return (
			fs.existsSync(path.join(dir, "HEAD")) &&
			fs.existsSync(path.join(dir, "objects")) &&
			fs.existsSync(path.join(dir, "refs"))
		);
	} catch {
		return false;
	}
}

function isArdSource(catalog: Pick<CatalogSourceConfig, "source" | "format">): boolean {
	if (catalog.format === "ard") return true;
	if (catalog.format === "marketplace") return false;
	return isArdCatalogSource(catalog.source);
}

function validateCatalogSource(source: string, format?: CatalogFormat): string {
	const s = typeof source === "string" ? source.trim() : "";
	if (!s || s.startsWith("-") || /[\u0000-\u001f]/.test(s) || s.startsWith("ext::") || s.startsWith("fd::")) {
		throw new Error(`unsafe or invalid catalog source: "${source}"`);
	}
	if (format === "ard" || isArdCatalogSource(s)) {
		const inner = unwrapArdSource(s);
		if (/^https?:\/\//i.test(inner)) {
			const safe = assertSafeArdUrl(inner, "ARD catalog source");
			return s.startsWith("ard:") ? `ard:${safe}` : safe;
		}
		if (/\s/.test(inner) && inner.startsWith("git:")) throw new Error(`invalid ARD catalog source: "${source}"`);
		return s.startsWith("ard:") ? `ard:${path.resolve(expandHome(inner))}` : path.resolve(expandHome(inner));
	}
	if (isGitSource(s)) {
		if (/\s/.test(s)) throw new Error(`git catalog source cannot contain whitespace: "${source}"`);
		return s;
	}
	return path.resolve(expandHome(s));
}

function isGitCatalogSource(source: string): boolean {
	if (isGitSource(source)) return true;
	const resolved = path.resolve(expandHome(source));
	return isBareGitRepo(resolved);
}

function parseGitCatalogSpec(source: string): { cloneUrl: string; ref?: string } {
	const s = source.trim();
	if (s.startsWith("git:")) {
		const spec = s.slice(4);
		const at = spec.lastIndexOf("@");
		if (at > 0) {
			return { cloneUrl: `https://${spec.slice(0, at)}`, ref: spec.slice(at + 1) };
		}
		return { cloneUrl: `https://${spec}` };
	}
	return { cloneUrl: s };
}

function runGitSafe(args: string[], cwd?: string): string {
	return execFileSync("git", [...SAFE_GIT_ARGS, ...args], {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 60_000,
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
	})
		.toString("utf8")
		.trim();
}

function syncGitCatalogRepo(cfg: PineConfig, catalog: CatalogSourceConfig): { root: string; commit: string } {
	const cacheDir = catalogCacheDir(cfg, catalog.id);
	const repoDir = catalogRepoDir(cfg, catalog.id);
	fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
	const { cloneUrl, ref } = parseGitCatalogSpec(catalog.source);

	const freshClone = (): string => {
		const tmpDir = path.join(cacheDir, `.repo-tmp-${process.pid}-${Date.now()}`);
		fs.rmSync(tmpDir, { recursive: true, force: true });
		try {
			runGitSafe(["clone", "--depth", "1", ...(ref ? ["--branch", ref] : []), "--", cloneUrl, tmpDir]);
			const sha = runGitSafe(["-C", tmpDir, "rev-parse", "HEAD"]);
			if (!COMMIT_RE.test(sha)) throw new Error(`git repository did not resolve a valid HEAD commit`);
			fs.rmSync(repoDir, { recursive: true, force: true });
			fs.renameSync(tmpDir, repoDir);
			return sha;
		} catch (e) {
			fs.rmSync(tmpDir, { recursive: true, force: true });
			throw new Error(`failed to clone catalog "${catalog.id}" from "${catalog.source}": ${errText(e)}`);
		}
	};

	if (fs.existsSync(path.join(repoDir, ".git"))) {
		try {
			const originUrl = runGitSafe(["-C", repoDir, "remote", "get-url", "origin"]);
			if (originUrl === cloneUrl) {
				runGitSafe(["-C", repoDir, "fetch", "--depth", "1", "origin", ...(ref ? [ref] : [])]);
				runGitSafe(["-C", repoDir, "reset", "--hard", "FETCH_HEAD"]);
				runGitSafe(["-C", repoDir, "clean", "-fd"]);
				const sha = runGitSafe(["-C", repoDir, "rev-parse", "HEAD"]);
				if (COMMIT_RE.test(sha)) return { root: repoDir, commit: sha };
			}
		} catch {
			// Fall back to a clean clone if fetch/reset fails (e.g. force-pushed history or changed remote).
		}
	}
	const commit = freshClone();
	return { root: repoDir, commit };
}

function persistCatalogs(cfg: PineConfig, catalogs: CatalogSourceConfig[]): void {
	const clean = catalogs.map((c) => ({
		id: c.id,
		name: c.name,
		source: c.source,
		...(c.format ? { format: c.format } : {}),
		...(c.builtin === true ? { builtin: true } : {}),
		enabled: c.enabled,
	}));
	editJson(path.join(cfg.home, "pine.json"), (json) => {
		json.catalogs = clean;
	});
	cfg.catalogs = clean;
}

function writeCacheSnapshot(cfg: PineConfig, id: string, snapshot: CatalogCacheSnapshot): void {
	const file = catalogIndexFile(cfg, id);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
	fs.renameSync(tmp, file);
}

function readCacheSnapshot(cfg: PineConfig, id: string): CatalogCacheSnapshot | undefined {
	const file = catalogIndexFile(cfg, id);
	if (!fs.existsSync(file)) return undefined;
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!isPlainObject(raw) || !Array.isArray(raw.entries) || typeof raw.manifestPath !== "string" || typeof raw.refreshedAt !== "string") {
			return undefined;
		}
		return raw as unknown as CatalogCacheSnapshot;
	} catch {
		return undefined;
	}
}

function normalizeAuthor(raw: unknown): CatalogAuthor | undefined {
	if (typeof raw === "string" && raw.trim()) return raw.trim();
	if (isPlainObject(raw)) {
		const out: { name?: string; email?: string; url?: string } = {};
		if (typeof raw.name === "string" && raw.name.trim()) out.name = raw.name.trim();
		if (typeof raw.email === "string" && raw.email.trim()) out.email = raw.email.trim();
		if (typeof raw.url === "string" && raw.url.trim()) out.url = raw.url.trim();
		return Object.keys(out).length ? out : undefined;
	}
	return undefined;
}

function normalizeTags(rawEntry: Record<string, unknown>): string[] | undefined {
	const raw = Array.isArray(rawEntry.tags) ? rawEntry.tags : Array.isArray(rawEntry.keywords) ? rawEntry.keywords : undefined;
	if (!raw) return undefined;
	const tags = raw.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim());
	return tags.length ? [...new Set(tags)] : undefined;
}

const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function isRootRelativePath(raw: string): boolean {
	const s = raw.trim();
	if (!s || s.includes("\0") || s.includes("\\") || s.startsWith("/") || s.startsWith("~")) return false;
	const segs = s.split("/").filter((p) => p !== "");
	return segs.length > 0 && segs.every((p) => p === ".");
}

function normalizeOptionalSubpath(raw: unknown, label: string): string | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !raw.trim()) throw new Error(`${label}: path must be a non-empty relative path`);
	const trimmed = raw.trim();
	if (isRootRelativePath(trimmed)) return undefined;
	return assertRelativePath(trimmed, label);
}

function normalizeOptionalRef(raw: unknown, label: string): string | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	const ref = raw.trim();
	if (ref.startsWith("-") || /[\s\u0000-\u001f]/.test(ref)) {
		throw new Error(`${label}: unsafe git ref "${ref}"`);
	}
	return ref;
}

function normalizeOptionalSha(raw: unknown, label: string): string | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	const sha = raw.trim().toLowerCase();
	if (!COMMIT_RE.test(sha)) {
		throw new Error(`${label}: invalid git commit sha "${raw}"`);
	}
	return sha;
}

type ExtractedEntrySource =
	| { source: string; subpath?: string; ref?: string; sha?: string }
	| { skippedReason: string };

function extractEntrySource(rawSource: unknown, pluginName: string): ExtractedEntrySource {
	if (typeof rawSource === "string") {
		const s = rawSource.trim();
		if (!s) throw new Error(`catalog plugin "${pluginName}": source must be a non-empty path or git URL`);
		return { source: s };
	}
	if (isPlainObject(rawSource)) {
		const kind = typeof rawSource.source === "string" ? rawSource.source.trim() : "";
		const label = `catalog plugin "${pluginName}"`;
		if (kind === "local" && typeof rawSource.path === "string" && rawSource.path.trim()) {
			return { source: rawSource.path.trim() };
		}
		if (kind === "url" && typeof rawSource.url === "string" && rawSource.url.trim()) {
			const url = rawSource.url.trim();
			const subpath = normalizeOptionalSubpath(rawSource.path, `${label}.source.path`);
			const ref = normalizeOptionalRef(rawSource.ref, `${label}.source.ref`);
			const sha = normalizeOptionalSha(rawSource.sha, `${label}.source.sha`);
			return { source: url, ...(subpath ? { subpath } : {}), ...(ref ? { ref } : {}), ...(sha ? { sha } : {}) };
		}
		if (kind === "github" && typeof rawSource.repo === "string" && GITHUB_REPO_RE.test(rawSource.repo.trim())) {
			const repo = rawSource.repo.trim();
			const subpath = normalizeOptionalSubpath(rawSource.path, `${label}.source.path`);
			const ref = normalizeOptionalRef(rawSource.ref, `${label}.source.ref`);
			const sha = normalizeOptionalSha(rawSource.sha, `${label}.source.sha`);
			return {
				source: `https://github.com/${repo}.git`,
				...(subpath ? { subpath } : {}),
				...(ref ? { ref } : {}),
				...(sha ? { sha } : {}),
			};
		}
		if (kind === "git-subdir" && typeof rawSource.url === "string" && rawSource.url.trim()) {
			const rawUrl = rawSource.url.trim();
			const url = GITHUB_REPO_RE.test(rawUrl) ? `https://github.com/${rawUrl}.git` : rawUrl;
			const subpath = normalizeOptionalSubpath(rawSource.path, `${label}.source.path`);
			const ref = normalizeOptionalRef(rawSource.ref, `${label}.source.ref`);
			const sha = normalizeOptionalSha(rawSource.sha, `${label}.source.sha`);
			return { source: url, ...(subpath ? { subpath } : {}), ...(ref ? { ref } : {}), ...(sha ? { sha } : {}) };
		}
		return { skippedReason: `unsupported source format "${kind || "object"}"` };
	}
	return { skippedReason: `unsupported source format (${typeof rawSource})` };
}

function findMarketplaceManifest(catalogRoot: string): { rel: string; full: string } {
	for (const rel of MARKETPLACE_PATHS) {
		const full = resolveConfined(catalogRoot, rel, rel);
		if (fs.existsSync(full) && fs.statSync(full).isFile()) return { rel, full };
	}
	throw new Error(`no marketplace manifest found in ${catalogRoot} (checked ${MARKETPLACE_PATHS.join(", ")})`);
}

function resolveLocalEntryDir(catalogRoot: string, rawSource: string, pluginRootRel: string | undefined, label: string): string {
	if (isRootRelativePath(rawSource)) {
		return realish(catalogRoot);
	}
	// Always validate the source path directly first so traversal patterns like `../foo` or `/abs` fail immediately.
	const directRel = assertRelativePath(rawSource, label);
	const directFull = resolveConfined(catalogRoot, directRel, label);
	if (fs.existsSync(directFull)) return directFull;
	if (pluginRootRel && !rawSource.startsWith("./")) {
		const joined = `${assertRelativePath(pluginRootRel, "metadata.pluginRoot")}/${directRel}`;
		return resolveConfined(catalogRoot, joined, label);
	}
	return directFull;
}

function normalizeInlineSkills(rawSkills: unknown, label: string): string[] | undefined {
	if (!Array.isArray(rawSkills) || rawSkills.length === 0) return undefined;
	const out: string[] = [];
	for (const item of rawSkills) {
		if (typeof item !== "string" || !item.trim()) continue;
		out.push(assertRelativePath(item.trim(), `${label}.skills`));
	}
	return out.length ? [...new Set(out)] : undefined;
}

function isSecurityPathError(err: unknown): boolean {
	const msg = errText(err);
	return /escapes|absolute path|invalid characters|symlink|unsafe git/i.test(msg);
}

/**
 * Inspect a local catalog directory (or cached git checkout) and return its parsed snapshot.
 * Enforces strict path and symlink confinement for the manifest and every local plugin entry.
 */
export function inspectCatalogDir(catalogRoot: string, commit?: string): CatalogCacheSnapshot {
	if (!fs.existsSync(catalogRoot) || !fs.statSync(catalogRoot).isDirectory()) {
		throw new Error(`catalog directory not found: ${catalogRoot}`);
	}
	const rootReal = realish(catalogRoot);
	const found = findMarketplaceManifest(rootReal);
	let rawManifest: unknown;
	try {
		rawManifest = JSON.parse(fs.readFileSync(found.full, "utf8"));
	} catch (e) {
		throw new Error(`invalid ${found.rel}: ${errText(e)}`);
	}
	if (!isPlainObject(rawManifest)) throw new Error(`${found.rel} must be a JSON object`);
	if (!Array.isArray(rawManifest.plugins)) throw new Error(`${found.rel}: "plugins" must be an array`);

	const metadata = isPlainObject(rawManifest.metadata) ? rawManifest.metadata : undefined;
	const pluginRootRel = typeof metadata?.pluginRoot === "string" && metadata.pluginRoot.trim() ? assertRelativePath(metadata.pluginRoot.trim(), "metadata.pluginRoot") : undefined;
	const resolvedCommit = commit ?? tryGitHead(rootReal);

	const seen = new Set<string>();
	const entries: CatalogPluginEntry[] = [];
	const warnings: string[] = [];

	for (let i = 0; i < rawManifest.plugins.length; i++) {
		const rawEntry = rawManifest.plugins[i];
		if (!isPlainObject(rawEntry)) throw new Error(`${found.rel}: plugins[${i}] must be an object`);
		const name = typeof rawEntry.name === "string" ? rawEntry.name.trim() : "";
		if (!name || !PLUGIN_NAME_RE.test(name)) {
			throw new Error(`${found.rel}: plugins[${i}].name must be a valid kebab-case identifier (got ${JSON.stringify(rawEntry.name)})`);
		}
		if (seen.has(name)) throw new Error(`${found.rel}: duplicate plugin entry "${name}"`);
		seen.add(name);

		const extracted = extractEntrySource(rawEntry.source, name);
		if ("skippedReason" in extracted) {
			warnings.push(`skipped "${name}": ${extracted.skippedReason}`);
			continue;
		}
		const { source: entrySource, subpath, ref, sha } = extracted;
		const inlineSkills = normalizeInlineSkills(rawEntry.skills, `${found.rel}: plugins.${name}`);
		const tags = normalizeTags(rawEntry);
		const author = normalizeAuthor(rawEntry.author);
		const entryDesc = typeof rawEntry.description === "string" && rawEntry.description.trim() ? rawEntry.description.trim() : undefined;
		const entryVersion = typeof rawEntry.version === "string" && rawEntry.version.trim() ? rawEntry.version.trim() : undefined;

		if (isGitSource(entrySource)) {
			if (entrySource.startsWith("-") || /[\s\u0000-\u001f]/.test(entrySource) || entrySource.startsWith("ext::") || entrySource.startsWith("fd::")) {
				throw new Error(`${found.rel}: plugins.${name}.source has an unsafe git URL`);
			}
			entries.push({
				name,
				...(entryDesc ? { description: entryDesc } : {}),
				...(entryVersion ? { version: entryVersion } : {}),
				source: entrySource,
				sourceType: "git",
				...(subpath ? { subpath } : {}),
				...(ref ? { ref } : {}),
				...(sha ? { sha } : {}),
				...(inlineSkills ? { inlineSkills } : {}),
				kind: rawEntry.kind === "agent" ? "agent" : "plugin",
				...(tags ? { tags } : {}),
				...(author ? { author } : {}),
				skills: [],
				mcpServers: [],
				requiredEnv: [],
			});
			continue;
		}

		// Local relative entry inside the catalog root: strictly confined.
		const localSource = subpath && isRootRelativePath(entrySource) ? subpath : entrySource;
		const pluginDir = resolveLocalEntryDir(rootReal, localSource, pluginRootRel, `${found.rel}: plugins.${name}.source`);
		if (!isInside(rootReal, realish(pluginDir))) {
			throw new Error(`${found.rel}: plugins.${name}.source "${localSource}" escapes catalog root`);
		}

		const validateOpts: ValidateAgentBundleOptions | undefined =
			inlineSkills || rawEntry.strict === false
				? {
						fallbackManifest: { name, ...(entryVersion ? { version: entryVersion } : {}), ...(entryDesc ? { description: entryDesc } : {}) },
						...(inlineSkills ? { skillDirs: inlineSkills } : {}),
					}
				: undefined;

		try {
			const validated = validateAgentBundle(pluginDir, validateOpts);
			const kind: BundleKind = validated.pineExtension !== undefined ? "agent" : "plugin";
			const version = validated.manifest.version ?? entryVersion;
			const description = entryDesc ?? validated.manifest.description;
			entries.push({
				name,
				...(description ? { description } : {}),
				...(version ? { version } : {}),
				source: localSource,
				sourceType: "local",
				...(inlineSkills ? { inlineSkills } : {}),
				kind,
				...(tags ? { tags } : {}),
				...(author ? { author } : {}),
				skills: [...new Set([...validated.skills.map((s) => s.name), ...validated.lockedSkills.map((s) => s.name)])].sort(),
				mcpServers: Object.keys(validated.mcp?.mcpServers ?? {}).sort(),
				requiredEnv: collectBundleRequiredEnv(validated),
				...(resolvedCommit ? { commit: resolvedCommit } : {}),
			});
		} catch (e) {
			if (isSecurityPathError(e)) throw e;
			entries.push({
				name,
				...(entryDesc ? { description: entryDesc } : {}),
				...(entryVersion ? { version: entryVersion } : {}),
				source: localSource,
				sourceType: "local",
				...(inlineSkills ? { inlineSkills } : {}),
				kind: "plugin",
				...(tags ? { tags } : {}),
				...(author ? { author } : {}),
				skills: [],
				mcpServers: [],
				requiredEnv: [],
				...(resolvedCommit ? { commit: resolvedCommit } : {}),
				error: errText(e),
			});
		}
	}

	const catalogName = typeof rawManifest.name === "string" && rawManifest.name.trim() ? rawManifest.name.trim() : undefined;
	const catalogDescription =
		typeof rawManifest.description === "string" && rawManifest.description.trim()
			? rawManifest.description.trim()
			: typeof metadata?.description === "string" && metadata.description.trim()
				? metadata.description.trim()
				: undefined;

	return {
		manifestPath: found.rel,
		...(catalogName ? { catalogName } : {}),
		...(catalogDescription ? { catalogDescription } : {}),
		...(resolvedCommit ? { commit: resolvedCommit } : {}),
		refreshedAt: new Date().toISOString(),
		entries,
		...(warnings.length ? { warnings } : {}),
	};
}

function toCatalogView(cfg: PineConfig, catalog: CatalogSourceConfig, snapshot?: CatalogCacheSnapshot): CatalogView {
	const snap = snapshot ?? readCacheSnapshot(cfg, catalog.id);
	return {
		...catalog,
		...(snap?.manifestPath ? { manifestPath: snap.manifestPath } : {}),
		...(snap?.catalogName ? { catalogName: snap.catalogName } : {}),
		...(snap?.catalogDescription ? { catalogDescription: snap.catalogDescription } : {}),
		...(snap?.commit ? { commit: snap.commit } : {}),
		...(snap?.refreshedAt ? { refreshedAt: snap.refreshedAt } : {}),
		...(snap?.warnings?.length ? { warnings: snap.warnings } : {}),
		...(snap?.truncated ? { truncated: true } : {}),
		...(snap?.registryUrls?.length ? { registryUrls: snap.registryUrls } : {}),
		entries: snap?.entries ?? [],
	};
}

function deriveCatalogId(source: string, name?: string): string {
	const basis =
		name?.trim() ||
		source
			.trim()
			.replace(/\/+$/, "")
			.replace(/\.git$/i, "")
			.split(/[/:]/)
			.filter(Boolean)
			.at(-1) ||
		"";
	const slug = basis
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 64);
	if (!slug || !CATALOG_ID_RE.test(slug) || Object.hasOwn(Object.prototype, slug) || RESERVED_CATALOG_IDS.has(slug)) {
		throw new Error(`could not derive a valid catalog id from "${source}"; pass an explicit id (lowercase letters, digits, "-" and "_")`);
	}
	return slug;
}

function findCatalog(cfg: PineConfig, id: string): CatalogSourceConfig {
	const found = cfg.catalogs.find((c) => c.id === id);
	if (!found) throw new CatalogNotFoundError(`unknown catalog "${id}"`);
	return found;
}

/** List configured catalogs together with their cached entries (no network fetch). */
export function listCatalogs(cfg: PineConfig): CatalogView[] {
	return cfg.catalogs.map((c) => toCatalogView(cfg, c));
}

/** Add a new catalog source to `pine.json` (and optionally refresh its cache). */
export async function addCatalog(cfg: PineConfig, options: AddCatalogOptions): Promise<CatalogView> {
	const source = validateCatalogSource(options.source, options.format);
	const format: CatalogFormat | undefined =
		options.format ?? (isArdCatalogSource(source) ? "ard" : undefined);
	const id = (options.id ? options.id.trim() : deriveCatalogId(unwrapArdSource(source), options.name)).trim();
	if (!CATALOG_ID_RE.test(id) || Object.hasOwn(Object.prototype, id) || RESERVED_CATALOG_IDS.has(id)) {
		throw new Error(`invalid catalog id "${id}": use lowercase letters, digits, "-" and "_" (reserved: p2p, agents)`);
	}
	if (cfg.catalogs.some((c) => c.id === id)) {
		throw new Error(`catalog "${id}" already exists`);
	}
	const name = options.name?.trim() || id;
	const entry: CatalogSourceConfig = {
		id,
		name,
		source,
		...(format ? { format } : {}),
		enabled: options.enabled !== false,
	};
	persistCatalogs(cfg, [...cfg.catalogs, entry]);
	if (options.refresh === true) {
		try {
			return await refreshCatalog(cfg, id);
		} catch (e) {
			if (isSecurityPathError(e)) {
				removeCatalog(cfg, id);
				throw e;
			}
			return { ...toCatalogView(cfg, entry), error: errText(e) };
		}
	}
	return toCatalogView(cfg, entry);
}

/** Remove a configured catalog (including built-in catalogs) and persist the removal in `pine.json`. */
export function removeCatalog(cfg: PineConfig, id: string): { removed: true; id: string } {
	findCatalog(cfg, id);
	const remaining = cfg.catalogs.filter((c) => c.id !== id);
	persistCatalogs(cfg, remaining);
	const cacheDir = catalogCacheDir(cfg, id);
	if (fs.existsSync(cacheDir)) fs.rmSync(cacheDir, { recursive: true, force: true });
	return { removed: true, id };
}

/** Enable or disable a configured catalog and persist the choice in `pine.json`. */
export function setCatalogEnabled(cfg: PineConfig, id: string, enabled: boolean): CatalogView {
	const target = findCatalog(cfg, id);
	const updated: CatalogSourceConfig = { ...target, enabled };
	persistCatalogs(
		cfg,
		cfg.catalogs.map((c) => (c.id === id ? updated : c)),
	);
	return toCatalogView(cfg, updated);
}

function ardEntriesToCatalogEntries(entries: ArdEntry[]): CatalogPluginEntry[] {
	const used = new Set<string>();
	return entries.map((e) => {
		const baseSlug = ardEntrySlug(e);
		let name = baseSlug;
		let suffix = 2;
		while (used.has(name)) {
			name = `${baseSlug.slice(0, 58)}-${suffix++}`;
		}
		used.add(name);
		const isAgentCard = e.type === MEDIA_A2A_AGENT_CARD || e.type === MEDIA_AGENT_CARD;
		return {
			name,
			...(e.description ? { description: e.description } : {}),
			...(e.version ? { version: e.version } : {}),
			source: e.url ?? e.identifier,
			sourceType: "ard",
			kind: isAgentCard ? "agent" : "plugin",
			mediaType: e.type,
			identifier: e.identifier,
			...(e.capabilities ? { capabilities: e.capabilities } : {}),
			...(e.representativeQueries ? { representativeQueries: e.representativeQueries } : {}),
			installable: e.installable,
			...(e.tags ? { tags: e.tags } : {}),
			skills: [],
			mcpServers: [],
			requiredEnv: [],
		};
	});
}

/** Recent live ARD registry search hits cached in-memory so `installFromCatalog` can resolve them by name/identifier. */
const liveArdSearchCache = new Map<string, Map<string, CatalogPluginEntry>>();
const MAX_LIVE_ARD_CACHE_PER_CATALOG = 200;

function rememberLiveArdEntries(catalogId: string, entries: CatalogPluginEntry[]): void {
	let map = liveArdSearchCache.get(catalogId);
	if (!map) {
		map = new Map();
		liveArdSearchCache.set(catalogId, map);
	}
	for (const entry of entries) {
		map.set(entry.name, entry);
		if (entry.identifier) map.set(entry.identifier, entry);
	}
	while (map.size > MAX_LIVE_ARD_CACHE_PER_CATALOG * 2) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		map.delete(oldest);
	}
}

async function refreshArdCatalog(cfg: PineConfig, catalog: CatalogSourceConfig): Promise<CatalogCacheSnapshot> {
	const inner = unwrapArdSource(catalog.source);
	const resolved = /^https?:\/\//i.test(inner)
		? await resolveRemoteArdCatalog(catalog.source)
		: inspectLocalArdCatalog(catalog.source);
	const snapshot: CatalogCacheSnapshot = {
		manifestPath: resolved.manifestPath,
		...(resolved.host ? { catalogName: resolved.host } : {}),
		...(resolved.specVersion ? { catalogDescription: `ARD / AI Catalog v${resolved.specVersion}` } : {}),
		refreshedAt: new Date().toISOString(),
		entries: ardEntriesToCatalogEntries(resolved.entries),
		...(resolved.warnings.length ? { warnings: resolved.warnings.slice(0, 50) } : {}),
		...(resolved.truncated ? { truncated: true } : {}),
		...(resolved.registryUrls?.length ? { registryUrls: resolved.registryUrls } : {}),
	};
	writeCacheSnapshot(cfg, catalog.id, snapshot);
	return snapshot;
}

/** Query live ARD v1.0 dynamic registries (`POST /search`) advertised by a configured ARD catalog. */
export async function searchCatalog(
	cfg: PineConfig,
	catalogId: string,
	query: string,
	pageSize = 25,
): Promise<{ entries: CatalogPluginEntry[]; warnings: string[] }> {
	const catalog = findCatalog(cfg, catalogId);
	if (!isArdSource(catalog)) return { entries: [], warnings: [] };
	const snapshot = readCacheSnapshot(cfg, catalog.id) ?? (await refreshArdCatalog(cfg, catalog));
	const registries = snapshot.registryUrls ?? [];
	if (registries.length === 0 || !query.trim()) return { entries: [], warnings: [] };

	const byId = new Map<string, ArdEntry>();
	const warnings: string[] = [];
	for (const regUrl of registries.slice(0, 3)) {
		try {
			const res = await searchArdRegistry(regUrl, query, { pageSize });
			warnings.push(...res.warnings);
			for (const entry of res.entries) {
				if (!byId.has(entry.identifier)) byId.set(entry.identifier, entry);
			}
		} catch (e) {
			warnings.push(`${regUrl}: ${errText(e)}`);
		}
	}
	const converted = ardEntriesToCatalogEntries([...byId.values()]);
	rememberLiveArdEntries(catalog.id, converted);
	return { entries: converted, warnings };
}

/** Fetch/reload a catalog's manifest (Git marketplace or ARD/AI Catalog), inspect all entries, and update its cache. */
export async function refreshCatalog(cfg: PineConfig, id: string): Promise<CatalogView> {
	const catalog = findCatalog(cfg, id);
	if (isArdSource(catalog)) {
		const snapshot = await refreshArdCatalog(cfg, catalog);
		return toCatalogView(cfg, catalog, snapshot);
	}
	let root: string;
	let commit: string | undefined;
	if (isGitCatalogSource(catalog.source)) {
		const synced = syncGitCatalogRepo(cfg, catalog);
		root = synced.root;
		commit = synced.commit;
	} else {
		root = path.resolve(expandHome(catalog.source));
		commit = tryGitHead(root);
	}
	const snapshot = inspectCatalogDir(root, commit);
	writeCacheSnapshot(cfg, catalog.id, snapshot);
	return toCatalogView(cfg, catalog, snapshot);
}

/** Resolve a named plugin inside a configured catalog (refreshing cache on first access if absent). */
export async function resolveCatalogPlugin(cfg: PineConfig, catalogId: string, pluginName: string): Promise<ResolvedCatalogPlugin> {
	const catalog = findCatalog(cfg, catalogId);
	const targetName = pluginName.trim();
	if (!targetName) throw new Error("plugin name required");

	if (isArdSource(catalog)) {
		const snapshot = readCacheSnapshot(cfg, catalog.id) ?? (await refreshArdCatalog(cfg, catalog));
		const entry =
			snapshot.entries.find((e) => e.name === targetName || e.identifier === targetName) ??
			liveArdSearchCache.get(catalog.id)?.get(targetName);
		if (!entry) {
			throw new CatalogNotFoundError(`entry "${targetName}" not found in ARD catalog "${catalogId}"`);
		}
		if (entry.installable === false || !isInstallableArdMediaType(entry.mediaType)) {
			throw new Error(
				`entry "${entry.name}" (${entry.mediaType ?? "unknown type"}) is discovery-only and cannot be installed`,
			);
		}
		return {
			catalog,
			entry,
			bundleSource: entry.source,
			sourceType: "ard",
			kind: entry.kind,
			...(entry.version ? { version: entry.version } : {}),
		};
	}

	let root: string;
	let commit: string | undefined;
	if (isGitCatalogSource(catalog.source)) {
		const repoDir = catalogRepoDir(cfg, catalog.id);
		if (!fs.existsSync(path.join(repoDir, ".git"))) {
			await refreshCatalog(cfg, catalog.id);
		}
		root = repoDir;
		commit = tryGitHead(repoDir);
	} else {
		root = path.resolve(expandHome(catalog.source));
		commit = tryGitHead(root);
	}

	const snapshot = inspectCatalogDir(root, commit);
	writeCacheSnapshot(cfg, catalog.id, snapshot);

	const entry = snapshot.entries.find((e) => e.name === targetName);
	if (!entry) {
		throw new CatalogNotFoundError(`plugin "${targetName}" not found in catalog "${catalogId}"`);
	}
	if (entry.error) {
		throw new Error(`plugin "${targetName}" in catalog "${catalogId}" is invalid: ${entry.error}`);
	}

	if (entry.sourceType === "git") {
		return {
			catalog,
			entry,
			bundleSource: entry.source,
			sourceType: "git",
			kind: entry.kind,
			...(entry.version ? { version: entry.version } : {}),
		};
	}

	const rootReal = realish(root);
	const foundManifest = findMarketplaceManifest(rootReal);
	const rawManifest = JSON.parse(fs.readFileSync(foundManifest.full, "utf8")) as Record<string, unknown>;
	const metadata = isPlainObject(rawManifest.metadata) ? rawManifest.metadata : undefined;
	const pluginRootRel = typeof metadata?.pluginRoot === "string" && metadata.pluginRoot.trim() ? assertRelativePath(metadata.pluginRoot.trim(), "metadata.pluginRoot") : undefined;
	const pluginDir = resolveLocalEntryDir(rootReal, entry.source, pluginRootRel, `catalog "${catalogId}" plugin "${targetName}"`);
	if (!isInside(rootReal, realish(pluginDir))) {
		throw new Error(`plugin "${targetName}" source escapes catalog root`);
	}
	const validateOpts: ValidateAgentBundleOptions | undefined = entry.inlineSkills
		? {
				fallbackManifest: { name: entry.name, ...(entry.version ? { version: entry.version } : {}), ...(entry.description ? { description: entry.description } : {}) },
				skillDirs: entry.inlineSkills,
			}
		: {
				fallbackManifest: { name: entry.name, ...(entry.version ? { version: entry.version } : {}), ...(entry.description ? { description: entry.description } : {}) },
			};
	const validated = validateAgentBundle(pluginDir, validateOpts);
	const kind: BundleKind = validated.pineExtension !== undefined ? "agent" : "plugin";

	return {
		catalog,
		entry,
		bundleSource: realish(pluginDir),
		sourceType: "local",
		kind,
		...(snapshot.commit ? { commit: snapshot.commit } : {}),
		...(validated.manifest.version ?? entry.version ? { version: validated.manifest.version ?? entry.version } : {}),
	};
}

function sanitizeBundleSlug(raw: string, fallback = "ard-item"): string {
	const s = raw
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 40);
	return s && /^[a-z0-9]/.test(s) ? s : fallback;
}

function ensureSkillFrontmatter(markdown: string, slug: string, description?: string): string {
	const trimmed = markdown.trimStart();
	if (/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(trimmed)) return markdown;
	const safeDesc = (description ?? `Skill installed from ARD catalog (${slug}).`)
		.replace(/[\r\n]+/g, " ")
		.replace(/"/g, '\\"')
		.slice(0, 300);
	return `---\nname: ${slug}\ndescription: "${safeDesc}"\n---\n\n${markdown}`;
}

async function stageArdEntryBundle(
	resolved: ResolvedCatalogPlugin,
	ardTempDir: string,
): Promise<{ bundleDir: string; downloadedZipFile?: string }> {
	const mediaType = resolved.entry.mediaType;

	if (mediaType === MEDIA_AGENT_PLUGINS_ZIP) {
		let zipBuf: Buffer;
		let downloadedZipFile: string | undefined;
		if (/^https?:\/\//i.test(resolved.bundleSource)) {
			const safeZipUrl = assertSafeArdUrl(resolved.bundleSource, "ARD plugin bundle URL");
			const fetched = await fetchToFile({
				url: safeZipUrl,
				trusted: new Set(),
				open: true,
				allowPrivate: false,
				maxBytes: MAX_ARD_BUNDLE_BYTES,
				timeoutMs: 30_000,
			});
			downloadedZipFile = fetched.file;
			zipBuf = fs.readFileSync(fetched.file);
		} else {
			const catalogPath = realish(path.resolve(expandHome(unwrapArdSource(resolved.catalog.source))));
			const catalogRoot = fs.statSync(catalogPath).isDirectory() ? catalogPath : path.dirname(catalogPath);
			const localZip = resolveConfined(catalogRoot, resolved.bundleSource, `ARD entry "${resolved.entry.name}"`);
			if (!isInside(catalogRoot, realish(localZip))) {
				throw new Error(`ARD bundle "${resolved.bundleSource}" escapes catalog root`);
			}
			const stat = fs.statSync(localZip);
			if (stat.size > MAX_ARD_BUNDLE_BYTES) {
				throw new Error(`ARD bundle exceeds ${MAX_ARD_BUNDLE_BYTES} byte limit`);
			}
			zipBuf = fs.readFileSync(localZip);
		}
		const extracted = extractZipToDir(zipBuf, ardTempDir, { maxArchiveBytes: MAX_ARD_BUNDLE_BYTES });
		return { bundleDir: extracted.rootDir, downloadedZipFile };
	}

	if (isArdSkillMediaType(mediaType)) {
		const fetchUrl = resolveArdSkillFetchUrl(resolved.bundleSource);
		const res = await fetchArdUrl(fetchUrl, MAX_ARD_SKILL_BYTES);
		if (res.status < 200 || res.status >= 300) {
			throw new Error(`failed to fetch ARD skill from ${fetchUrl}: HTTP ${res.status}`);
		}
		const ct = (res.contentType ?? "").toLowerCase();
		const head = res.body.trimStart().slice(0, 64).toLowerCase();
		if (ct.includes("text/html") || head.startsWith("<!doctype") || head.startsWith("<html")) {
			throw new Error(`ARD skill URL ${fetchUrl} returned HTML instead of a SKILL.md document`);
		}
		const slug = sanitizeBundleSlug(resolved.entry.name, "ard-skill");
		const skillDir = path.join(ardTempDir, "skills", slug);
		fs.mkdirSync(skillDir, { recursive: true, mode: 0o700 });
		fs.writeFileSync(
			path.join(skillDir, "SKILL.md"),
			ensureSkillFrontmatter(res.body, slug, resolved.entry.description),
			{ mode: 0o600 },
		);
		fs.writeFileSync(
			path.join(ardTempDir, "plugin.json"),
			`${JSON.stringify(
				{
					$schema: AGENT_PLUGIN_SCHEMA,
					name: slug,
					...(resolved.version && /^\d+\.\d+\.\d+/.test(resolved.version) ? { version: resolved.version } : {}),
					...(resolved.entry.description ? { description: resolved.entry.description } : {}),
				},
				null,
				2,
			)}\n`,
			{ mode: 0o600 },
		);
		return { bundleDir: ardTempDir };
	}

	if (isArdMcpMediaType(mediaType)) {
		const safeUrl = assertSafeArdUrl(resolved.bundleSource, "ARD MCP server card URL");
		const res = await fetchArdUrl(safeUrl);
		if (res.status < 200 || res.status >= 300) {
			throw new Error(`failed to fetch MCP server card from ${safeUrl}: HTTP ${res.status}`);
		}
		let rawCard: unknown;
		try {
			rawCard = JSON.parse(res.body);
		} catch (e) {
			throw new Error(`invalid JSON in MCP server card ${safeUrl}: ${errText(e)}`);
		}
		const remote = extractRemoteMcpFromCard(rawCard);
		const slug = sanitizeBundleSlug(resolved.entry.name, "ard-mcp");
		const desc = resolved.entry.description ?? remote.description;
		fs.writeFileSync(
			path.join(ardTempDir, "plugin.json"),
			`${JSON.stringify(
				{
					$schema: AGENT_PLUGIN_SCHEMA,
					name: slug,
					...(resolved.version && /^\d+\.\d+\.\d+/.test(resolved.version) ? { version: resolved.version } : {}),
					...(desc ? { description: desc } : {}),
				},
				null,
				2,
			)}\n`,
			{ mode: 0o600 },
		);
		fs.writeFileSync(
			path.join(ardTempDir, "mcp.json"),
			`${JSON.stringify({ $schema: AGENT_PLUGIN_MCP_SCHEMA, mcpServers: { [slug]: { url: remote.url } } }, null, 2)}\n`,
			{ mode: 0o600 },
		);
		return { bundleDir: ardTempDir };
	}

	throw new Error(`unsupported ARD media type "${mediaType ?? "unknown"}"`);
}

/**
 * Install a plugin from a configured catalog either as a new Pine agent (`mode: "agent"`)
 * or attached to an existing Pine agent (`mode: "attach"`).
 * Default `mode`: `"agent"` for `kind: "agent"`, `"attach"` for `kind: "plugin"`.
 */
export async function installFromCatalog(
	cfg: PineConfig,
	catalogId: string,
	pluginName: string,
	options: InstallFromCatalogOptions = {},
): Promise<CatalogInstallResult> {
	if (options.mode !== undefined && options.mode !== "agent" && options.mode !== "attach") {
		throw new Error('mode must be "agent" or "attach"');
	}
	const resolved = await resolveCatalogPlugin(cfg, catalogId, pluginName);
	let clonedExternalDir: string | undefined;
	let ardTempDir: string | undefined;
	let downloadedZipFile: string | undefined;
	let effectiveBundleDir = resolved.bundleSource;
	let effectiveKind: BundleKind = resolved.kind;
	let effectiveCommit = resolved.commit;
	let effectiveVersion = resolved.version;
	const validateOptions: ValidateAgentBundleOptions | undefined =
		resolved.sourceType === "ard"
			? undefined
			: {
					fallbackManifest: {
						name: resolved.entry.name,
						...(resolved.entry.version ? { version: resolved.entry.version } : {}),
						...(resolved.entry.description ? { description: resolved.entry.description } : {}),
					},
					...(resolved.entry.inlineSkills ? { skillDirs: resolved.entry.inlineSkills } : {}),
				};

	try {
		if (resolved.sourceType === "git") {
			clonedExternalDir = cloneGitBundle(resolved.bundleSource, {
				ref: resolved.entry.ref,
				sha: resolved.entry.sha,
			});
			effectiveBundleDir = resolved.entry.subpath
				? resolveConfined(clonedExternalDir, resolved.entry.subpath, `plugin "${resolved.entry.name}" subpath`)
				: clonedExternalDir;
			if (!isInside(realish(clonedExternalDir), realish(effectiveBundleDir))) {
				throw new Error(`plugin "${resolved.entry.name}" subpath escapes cloned repository`);
			}
			const validated = validateAgentBundle(effectiveBundleDir, validateOptions);
			effectiveKind = validated.pineExtension !== undefined ? "agent" : "plugin";
			effectiveCommit = tryGitHead(clonedExternalDir);
			effectiveVersion = validated.manifest.version ?? resolved.version;
		} else if (resolved.sourceType === "ard") {
			ardTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-ard-bundle-"));
			const staged = await stageArdEntryBundle(resolved, ardTempDir);
			effectiveBundleDir = staged.bundleDir;
			downloadedZipFile = staged.downloadedZipFile;
			const validated = validateAgentBundle(effectiveBundleDir);
			effectiveKind = validated.pineExtension !== undefined ? "agent" : "plugin";
			effectiveVersion = validated.manifest.version ?? resolved.version;
		}

		const mode: CatalogInstallMode = options.mode ?? (effectiveKind === "agent" ? "agent" : "attach");
		const provenance: BundleProvenance = {
			catalog: catalogId,
			source: resolved.sourceType === "git" || resolved.sourceType === "ard" ? resolved.bundleSource : resolved.catalog.source,
			plugin: resolved.entry.name,
			...(effectiveVersion ? { version: effectiveVersion } : {}),
			...(effectiveCommit ? { commit: effectiveCommit } : {}),
			importedAt: new Date().toISOString(),
			kind: effectiveKind,
		};

		if (mode === "agent") {
			const result = await importAgentBundle(cfg, effectiveBundleDir, {
				...(options.id ? { id: options.id } : {}),
				dryRun: options.dryRun === true,
				...(options.env ? { env: options.env } : {}),
				...(options.onSecrets ? { onSecrets: options.onSecrets } : {}),
				...(validateOptions ? { validateOptions } : {}),
				provenance,
			});
			return { mode: "agent", catalog: catalogId, plugin: resolved.entry.name, provenance, result };
		}

		const result = await attachPluginToAgent(cfg, effectiveBundleDir, {
			...(options.agentId ? { agentId: options.agentId } : {}),
			dryRun: options.dryRun === true,
			...(options.env ? { env: options.env } : {}),
			...(options.onSecrets ? { onSecrets: options.onSecrets } : {}),
			...(validateOptions ? { validateOptions } : {}),
			provenance,
		});
		return { mode: "attach", catalog: catalogId, plugin: resolved.entry.name, provenance, result };
	} finally {
		if (clonedExternalDir) {
			try {
				fs.rmSync(clonedExternalDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			} catch {}
		}
		if (ardTempDir) {
			try {
				fs.rmSync(ardTempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			} catch {}
		}
		if (downloadedZipFile) {
			try {
				fs.rmSync(downloadedZipFile, { force: true });
			} catch {}
		}
	}
}

export interface CatalogValidationPluginSummary {
	name: string;
	version?: string;
	kind: BundleKind;
	skills: string[];
	lockedSkills: string[];
	requiredEnv: string[];
}

export interface CatalogValidationResult {
	ok: boolean;
	root: string;
	manifestPath?: string;
	catalogName?: string;
	version?: string;
	plugins: CatalogValidationPluginSummary[];
	filesScanned: number;
	errors: string[];
}

const VALIDATE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_BUNDLE_EXACT = new Set([".env", "memory.md", "user.md", "auth.json", "sessions", "origin.json", "origin-base"]);

function isForbiddenCatalogBundleFile(name: string): boolean {
	const lower = name.toLowerCase();
	return (
		FORBIDDEN_BUNDLE_EXACT.has(lower) ||
		lower.startsWith(".env.") ||
		lower.startsWith("oauth") ||
		lower.endsWith(".pem") ||
		lower.endsWith(".key")
	);
}

/**
 * Validate a local Pine catalog repository directory (standalone — does not require a Pine home).
 * Checks marketplace manifest schema, symlink confinement, forbidden private files, every local
 * Agent Plugins bundle (including `dev.pmndre.pine/`, `mcp.json`, `skills/`, and `skills-lock.json`),
 * unregistered `agents/` directories, and hardcoded secrets across the repository.
 */
export function validateCatalogDir(catalogRoot: string): CatalogValidationResult {
	const resolvedInput = path.resolve(expandHome(catalogRoot));
	const errors: string[] = [];
	const plugins: CatalogValidationPluginSummary[] = [];
	let filesScanned = 0;

	if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isDirectory()) {
		return {
			ok: false,
			root: resolvedInput,
			plugins,
			filesScanned: 0,
			errors: [`catalog directory not found: ${resolvedInput}`],
		};
	}

	const rootReal = realish(resolvedInput);
	const emptyEnv = new Map<string, string>();

	// 1. Walk the repository for escaping symlinks and leaked secrets across all text files.
	const walkRepo = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".pine") continue;
			const full = path.join(dir, entry.name);
			const rel = path.relative(rootReal, full);
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink()) {
				const target = realish(full);
				if (!isInside(rootReal, target)) {
					errors.push(`${rel}: symlink escapes catalog root`);
				}
				continue;
			}
			if (st.isDirectory()) {
				walkRepo(full);
			} else if (st.isFile()) {
				filesScanned += 1;
				const buf = fs.readFileSync(full);
				if (isBinaryBuffer(buf)) continue;
				try {
					scanTextForSecrets(buf.toString("utf8"), rel, emptyEnv);
				} catch (e) {
					errors.push(errText(e));
				}
			}
		}
	};
	walkRepo(rootReal);

	// 2. Discover and validate the marketplace manifest.
	let manifestPath: string | undefined;
	let catalogName: string | undefined;
	let version: string | undefined;

	let found: { rel: string; full: string };
	try {
		found = findMarketplaceManifest(rootReal);
		manifestPath = found.rel;
	} catch (e) {
		errors.push(errText(e));
		return { ok: false, root: rootReal, plugins, filesScanned, errors };
	}

	let rawManifest: unknown;
	try {
		rawManifest = JSON.parse(fs.readFileSync(found.full, "utf8"));
	} catch (e) {
		errors.push(`invalid ${found.rel}: ${errText(e)}`);
		return { ok: false, root: rootReal, manifestPath, plugins, filesScanned, errors };
	}
	if (!isPlainObject(rawManifest)) {
		errors.push(`${found.rel}: root must be a JSON object`);
		return { ok: false, root: rootReal, manifestPath, plugins, filesScanned, errors };
	}

	if (typeof rawManifest.name === "string" && PLUGIN_NAME_RE.test(rawManifest.name.trim())) {
		catalogName = rawManifest.name.trim();
	} else if (rawManifest.name !== undefined) {
		errors.push(`${found.rel}: invalid "name"`);
	}

	if (rawManifest.owner !== undefined) {
		if (!isPlainObject(rawManifest.owner) || typeof rawManifest.owner.name !== "string" || !rawManifest.owner.name.trim()) {
			errors.push(`${found.rel}: "owner.name" must be a non-empty string`);
		} else if (rawManifest.owner.url !== undefined) {
			const parsed = typeof rawManifest.owner.url === "string" ? URL.parse(rawManifest.owner.url) : null;
			if (!parsed || parsed.protocol !== "https:") {
				errors.push(`${found.rel}: "owner.url" must be a valid https:// URL`);
			}
		}
	}

	const metadata = isPlainObject(rawManifest.metadata) ? rawManifest.metadata : undefined;
	if (metadata?.version !== undefined) {
		if (typeof metadata.version !== "string" || !VALIDATE_SEMVER_RE.test(metadata.version)) {
			errors.push(`${found.rel}: "metadata.version" must be a valid semver string`);
		} else {
			version = metadata.version;
		}
	}

	let pluginRootRel: string | undefined;
	if (typeof metadata?.pluginRoot === "string" && metadata.pluginRoot.trim()) {
		try {
			pluginRootRel = assertRelativePath(metadata.pluginRoot.trim(), "metadata.pluginRoot");
		} catch (e) {
			errors.push(errText(e));
		}
	}

	if (!Array.isArray(rawManifest.plugins) || rawManifest.plugins.length === 0) {
		errors.push(`${found.rel}: "plugins" must be a non-empty array`);
		return {
			ok: false,
			root: rootReal,
			manifestPath,
			...(catalogName ? { catalogName } : {}),
			...(version ? { version } : {}),
			plugins,
			filesScanned,
			errors,
		};
	}

	// 3. Validate each plugin entry and every local bundle directory.
	const seenNames = new Set<string>();
	const registeredDirs = new Set<string>();

	for (let i = 0; i < rawManifest.plugins.length; i++) {
		const rawEntry = rawManifest.plugins[i];
		const label = `${found.rel}: plugins[${i}]`;
		if (!isPlainObject(rawEntry)) {
			errors.push(`${label}: must be an object`);
			continue;
		}
		const name = typeof rawEntry.name === "string" ? rawEntry.name.trim() : "";
		if (!name || !PLUGIN_NAME_RE.test(name)) {
			errors.push(`${label}.name: invalid kebab-case identifier`);
			continue;
		}
		if (seenNames.has(name)) {
			errors.push(`${label}.name: duplicate plugin "${name}"`);
			continue;
		}
		seenNames.add(name);

		const entryVersion = typeof rawEntry.version === "string" ? rawEntry.version.trim() : undefined;
		if (rawEntry.version !== undefined && (!entryVersion || !VALIDATE_SEMVER_RE.test(entryVersion))) {
			errors.push(`${label}.version: invalid semver string`);
		}
		const entryDesc = typeof rawEntry.description === "string" && rawEntry.description.trim() ? rawEntry.description.trim() : undefined;

		let extracted: ReturnType<typeof extractEntrySource>;
		try {
			extracted = extractEntrySource(rawEntry.source, name);
		} catch (e) {
			errors.push(`${label}.source: ${errText(e)}`);
			continue;
		}
		if ("skippedReason" in extracted) {
			errors.push(`${label}.source: ${extracted.skippedReason}`);
			continue;
		}
		const { source: entrySource, subpath } = extracted;

		if (isGitSource(entrySource)) {
			if (entrySource.startsWith("-") || /[\s\u0000-\u001f]/.test(entrySource) || entrySource.startsWith("ext::") || entrySource.startsWith("fd::")) {
				errors.push(`${label}.source: unsafe git URL`);
				continue;
			}
			plugins.push({
				name,
				...(entryVersion ? { version: entryVersion } : {}),
				kind: rawEntry.kind === "agent" ? "agent" : "plugin",
				skills: [],
				lockedSkills: [],
				requiredEnv: [],
			});
			continue;
		}

		let inlineSkills: string[] | undefined;
		try {
			inlineSkills = normalizeInlineSkills(rawEntry.skills, `${found.rel}: plugins.${name}`);
		} catch (e) {
			errors.push(errText(e));
			continue;
		}

		const localSource = subpath && isRootRelativePath(entrySource) ? subpath : entrySource;
		let pluginDir: string;
		try {
			pluginDir = resolveLocalEntryDir(rootReal, localSource, pluginRootRel, `${label}.source`);
			if (!isInside(rootReal, realish(pluginDir))) {
				throw new Error(`${label}.source "${localSource}" escapes catalog root`);
			}
		} catch (e) {
			errors.push(errText(e));
			continue;
		}
		registeredDirs.add(realish(pluginDir));

		if (!fs.existsSync(pluginDir) || !fs.statSync(pluginDir).isDirectory()) {
			errors.push(`${label}.source: directory "${localSource}" does not exist`);
			continue;
		}

		// Reject forbidden private files anywhere inside the bundle.
		const walkForbidden = (dir: string) => {
			for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
				if (item.name === ".git") continue;
				const full = path.join(dir, item.name);
				if (isForbiddenCatalogBundleFile(item.name)) {
					errors.push(`${path.relative(rootReal, full)}: forbidden private file inside agent bundle`);
				}
				if (item.isDirectory() && !item.isSymbolicLink()) walkForbidden(full);
			}
		};
		walkForbidden(pluginDir);

		const validateOpts: ValidateAgentBundleOptions | undefined =
			inlineSkills || rawEntry.strict === false
				? {
						fallbackManifest: { name, ...(entryVersion ? { version: entryVersion } : {}), ...(entryDesc ? { description: entryDesc } : {}) },
						...(inlineSkills ? { skillDirs: inlineSkills } : {}),
					}
				: undefined;

		try {
			const validated = validateAgentBundle(pluginDir, validateOpts);
			if (validated.manifest.name !== name) {
				errors.push(`${localSource}/plugin.json: "name" (${validated.manifest.name}) does not match marketplace entry "${name}"`);
			}
			if (entryVersion && validated.manifest.version && validated.manifest.version !== entryVersion) {
				errors.push(`${localSource}/plugin.json: "version" (${validated.manifest.version}) does not match marketplace entry "${entryVersion}"`);
			}
			scanBundleForHardcodedSecrets(pluginDir, validated);
			const kind: BundleKind = validated.pineExtension !== undefined ? "agent" : "plugin";
			const lockedNames = validated.lockedSkills.map((s) => s.name).sort();
			plugins.push({
				name,
				...(validated.manifest.version ?? entryVersion ? { version: validated.manifest.version ?? entryVersion } : {}),
				kind,
				skills: [...new Set([...validated.skills.map((s) => s.name), ...lockedNames])].sort(),
				lockedSkills: lockedNames,
				requiredEnv: collectBundleRequiredEnv(validated),
			});
		} catch (e) {
			errors.push(`${localSource}: ${errText(e)}`);
		}
	}

	// 4. Ensure every directory under agents/ is registered in marketplace.json.
	const agentsRoot = path.join(rootReal, "agents");
	if (fs.existsSync(agentsRoot) && fs.statSync(agentsRoot).isDirectory()) {
		for (const sub of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
			if (!sub.isDirectory() || sub.name.startsWith(".")) continue;
			const full = realish(path.join(agentsRoot, sub.name));
			if (!registeredDirs.has(full)) {
				errors.push(`agents/${sub.name}: directory is not registered in ${found.rel}`);
			}
		}
	}

	return {
		ok: errors.length === 0,
		root: rootReal,
		manifestPath,
		...(catalogName ? { catalogName } : {}),
		...(version ? { version } : {}),
		plugins,
		filesScanned,
		errors,
	};
}
