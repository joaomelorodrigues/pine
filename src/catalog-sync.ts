// Bidirectional 3-way sync between a catalog-installed Pine agent, its baseline
// snapshot (`origin-base/`), and its upstream catalog source (`origin.json`).
//
// Powers the bundled `catalog-sync` skill, `catalog_sync` agent tool, `pine catalog`
// CLI subcommands, and Control API endpoints:
// - `inspectCatalogSync`: 3-way status + unified diffs (base vs local vs upstream)
// - `advanceCatalogBase`: advance `origin.json` + `origin-base/` after an owner-approved pull
// - `stageUpstreamBundle`: stage a secret-free, validated Agent Plugins bundle for an upstream PR

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	assertRelativePath,
	type BundleProvenance,
	cloneGitBundle,
	collectBundleRequiredEnv,
	collectEnvSecrets,
	copyDirRecursive,
	isBinaryBuffer,
	isGitSource,
	normalizeExportText,
	ORIGIN_BASE_DIR,
	ORIGIN_FILE,
	PINE_EXTENSION_KEY,
	PINE_TEMPLATE_REL,
	readBundleMcpJson,
	readOrSynthesizePluginJson,
	resolveConfined,
	resolveImportText,
	scanBundleForHardcodedSecrets,
	scanTextForSecrets,
	SKILLS_LOCK_FILE,
	snapshotOriginBase,
	stageLockedSkills,
	stageValidatedSkills,
	tryGitHead,
	validateAgentBundle,
	type ValidatedAgentBundle,
	writeAtomicJson,
} from "./agent-bundle.ts";
import { CatalogNotFoundError, refreshCatalog, resolveCatalogPlugin } from "./agent-catalog.ts";
import { type AgentConfig, agentSkillsDir, type PineConfig } from "./config.ts";
import { install, propose, storeDir, uninstall } from "./extensions.ts";
import { isInside, realish } from "./security.ts";
import { errText, expandHome } from "./util.ts";

export type CatalogSyncArea = "instructions" | "files" | "skills" | "metadata";

export type CatalogSyncState =
	| "unchanged"
	| "local-only"
	| "upstream-only"
	| "both-modified"
	| "converged"
	| "added-upstream"
	| "deleted-upstream"
	| "deleted-local";

export interface CatalogSyncFileEntry {
	path: string;
	area: CatalogSyncArea;
	state: CatalogSyncState;
	binary?: boolean;
	localDiff?: string;
	upstreamDiff?: string;
	baseContent?: string;
	localContent?: string;
	upstreamContent?: string;
}

export interface CatalogSyncStatus {
	agentId: string;
	origin: BundleProvenance;
	upstreamCommit?: string;
	upstreamVersion?: string;
	upstreamError?: string;
	upToDate: boolean;
	hasLocalChanges: boolean;
	hasUpstreamChanges: boolean;
	files: CatalogSyncFileEntry[];
	untrackedWorkspaceFiles: string[];
}

export interface InspectCatalogSyncOptions {
	refresh?: boolean;
	includeDiff?: boolean;
	includeContents?: boolean;
	files?: string[];
}

export interface AdvanceCatalogBaseOptions {
	refresh?: boolean;
	syncSkills?: boolean;
}

export interface AdvanceCatalogBaseResult {
	agentId: string;
	origin: BundleProvenance;
	previousCommit?: string;
	skillsUpdated: boolean;
}

export interface StageUpstreamOptions {
	/** Overlay modified local workspace files onto the `origin-base/` baseline (default true). */
	includeLocal?: boolean;
	/** Restrict local overlay to these sync paths (e.g. `["AGENTS.md", "files/runbook.md"]`). */
	files?: string[];
}

export interface StageUpstreamResult {
	agentId: string;
	outDir: string;
	files: string[];
	overlayedLocal: string[];
	skills: string[];
	requiredEnv: string[];
	pluginName: string;
	version?: string;
}

interface SnapFile {
	buf: Buffer;
	binary: boolean;
	text?: string;
}

const INSTRUCTION_FILES = ["AGENTS.md", "SOUL.md", "TOOLS.md"] as const;
const METADATA_FILES = ["plugin.json", "agent-template.json", "mcp.json", SKILLS_LOCK_FILE] as const;
const EXCLUDED_UNTRACKED_SEGMENTS = new Set([
	"memory.md",
	"user.md",
	".env",
	"origin.json",
	"origin-base",
	"inbox",
	"trash",
	"logs",
	"sessions",
	"designs",
	"node_modules",
	".git",
	".pine",
	"scratch",
	"tmp",
]);
const MAX_DIFF_LINES = 1500;
const MAX_CONTENT_CHARS = 32_000;
const MAX_UNTRACKED_FILES = 50;

/** Fast check used to decide whether an agent should receive the bundled `catalog-sync` skill/tool. */
export function hasCatalogOrigin(agent: Pick<AgentConfig, "dir">): boolean {
	return fs.existsSync(path.join(agent.dir, ORIGIN_FILE));
}

/** Read and validate `<agentDir>/origin.json`, returning `undefined` when absent. */
export function readAgentOrigin(agent: Pick<AgentConfig, "dir">): BundleProvenance | undefined {
	const file = path.join(agent.dir, ORIGIN_FILE);
	if (!fs.existsSync(file)) return undefined;
	const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
	if (!raw || typeof raw !== "object" || typeof raw.source !== "string" || typeof raw.plugin !== "string" || typeof raw.importedAt !== "string") {
		throw new Error(`invalid ${ORIGIN_FILE} for agent`);
	}
	return {
		...(typeof raw.catalog === "string" ? { catalog: raw.catalog } : {}),
		source: raw.source,
		plugin: raw.plugin,
		...(typeof raw.version === "string" ? { version: raw.version } : {}),
		...(typeof raw.commit === "string" ? { commit: raw.commit } : {}),
		importedAt: raw.importedAt,
		...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
		kind: raw.kind === "plugin" ? "plugin" : "agent",
	};
}

function bufSnap(buf: Buffer): SnapFile {
	const binary = isBinaryBuffer(buf);
	return binary ? { buf, binary: true } : { buf, binary: false, text: buf.toString("utf8") };
}

function readSnapFile(filePath: string): SnapFile {
	return bufSnap(fs.readFileSync(filePath));
}

function textSnap(text: string): SnapFile {
	return { buf: Buffer.from(text, "utf8"), binary: false, text };
}

function sameSnap(a: SnapFile | undefined, b: SnapFile | undefined): boolean {
	if (a === undefined && b === undefined) return true;
	if (a === undefined || b === undefined) return false;
	return a.buf.equals(b.buf);
}

function isForbiddenSyncPath(rel: string): boolean {
	const norm = rel.replace(/\\/g, "/");
	for (const seg of norm.split("/")) {
		const lower = seg.toLowerCase();
		if (
			lower === ".env" ||
			lower.startsWith(".env.") ||
			lower === "memory.md" ||
			lower === "user.md" ||
			lower === "auth.json" ||
			lower === "sessions" ||
			lower === ".git" ||
			lower.startsWith("oauth") ||
			lower.endsWith(".pem") ||
			lower.endsWith(".key")
		) {
			return true;
		}
	}
	return false;
}

function walkTreeToMap(dir: string, rootReal: string, prefix: string, out: Map<string, SnapFile>, transformText?: (text: string) => string): void {
	if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
	const walk = (cur: string, relPrefix: string) => {
		for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			const full = path.join(cur, entry.name);
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink()) continue;
			if (!isInside(rootReal, realish(full))) continue;
			if (st.isDirectory()) {
				walk(full, rel);
			} else if (st.isFile()) {
				const syncKey = `${prefix}${rel}`;
				if (isForbiddenSyncPath(rel)) continue;
				const snap = readSnapFile(full);
				if (!snap.binary && transformText && snap.text !== undefined) {
					out.set(syncKey, textSnap(transformText(snap.text)));
				} else {
					out.set(syncKey, snap);
				}
			}
		}
	};
	walk(dir, "");
}

function readOriginBaseTree(agent: AgentConfig): Map<string, SnapFile> {
	const baseDir = path.join(agent.dir, ORIGIN_BASE_DIR);
	const out = new Map<string, SnapFile>();
	if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) return out;
	const baseReal = realish(baseDir);

	for (const name of [...INSTRUCTION_FILES, ...METADATA_FILES]) {
		const full = path.join(baseDir, name);
		if (fs.existsSync(full) && fs.lstatSync(full).isFile() && isInside(baseReal, realish(full))) {
			out.set(name, readSnapFile(full));
		}
	}
	walkTreeToMap(path.join(baseDir, "files"), baseReal, "files/", out);
	walkTreeToMap(path.join(baseDir, "skills"), baseReal, "skills/", out);
	return out;
}

function readUpstreamTree(bundleRoot: string, validated: ValidatedAgentBundle, workspace: string, home: string): Map<string, SnapFile> {
	const out = new Map<string, SnapFile>();
	const rootReal = realish(bundleRoot);
	const resolveText = (t: string) => resolveImportText(t, workspace, home);

	out.set("plugin.json", bufSnap(readOrSynthesizePluginJson(bundleRoot, validated.manifest)));
	for (const name of INSTRUCTION_FILES) {
		const src = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/${name}`, name);
		if (fs.existsSync(src) && fs.lstatSync(src).isFile()) {
			out.set(name, textSnap(resolveText(fs.readFileSync(src, "utf8"))));
		}
	}
	const tplRel = validated.pineExtension?.template ?? PINE_TEMPLATE_REL;
	const tplSrc = resolveConfined(bundleRoot, tplRel, "agent-template.json");
	if (fs.existsSync(tplSrc) && fs.lstatSync(tplSrc).isFile()) {
		out.set("agent-template.json", readSnapFile(tplSrc));
	}
	const mcpBytes = readBundleMcpJson(bundleRoot);
	if (mcpBytes) {
		out.set("mcp.json", bufSnap(mcpBytes));
	}
	const lockSrc = resolveConfined(bundleRoot, SKILLS_LOCK_FILE, SKILLS_LOCK_FILE);
	if (fs.existsSync(lockSrc) && fs.lstatSync(lockSrc).isFile()) {
		out.set(SKILLS_LOCK_FILE, readSnapFile(lockSrc));
	}
	const extraDir = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/files`, `${PINE_EXTENSION_KEY}/files`);
	walkTreeToMap(extraDir, rootReal, "files/", out, resolveText);
	const seenSkillSlugs = new Set<string>();
	for (const sk of validated.skills) {
		const slug = path.basename(sk.dir);
		if (seenSkillSlugs.has(slug)) continue;
		seenSkillSlugs.add(slug);
		walkTreeToMap(sk.dir, rootReal, `skills/${slug}/`, out);
	}
	return out;
}

function findInstalledSkillPackageDir(agent: AgentConfig, pluginName: string): string | undefined {
	const localPkgs = path.join(agent.dir, "packages", "local");
	if (!fs.existsSync(localPkgs) || !fs.statSync(localPkgs).isDirectory()) return undefined;
	for (const candidate of [pluginName, agent.id]) {
		const dir = path.join(localPkgs, candidate, "skills");
		if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
	}
	return undefined;
}

function readLocalTree(agent: AgentConfig, origin: BundleProvenance, baseTree: Map<string, SnapFile>, upstreamTree?: Map<string, SnapFile>): Map<string, SnapFile> {
	const out = new Map<string, SnapFile>();
	const wsReal = realish(agent.workspace);

	for (const name of INSTRUCTION_FILES) {
		const full = path.join(agent.workspace, name);
		if (fs.existsSync(full) && fs.lstatSync(full).isFile() && isInside(wsReal, realish(full))) {
			out.set(name, readSnapFile(full));
		}
	}

	// Track every `files/<rel>` known from either `origin-base/` or upstream.
	const trackedFiles = new Set<string>();
	for (const key of baseTree.keys()) if (key.startsWith("files/")) trackedFiles.add(key);
	if (upstreamTree) {
		for (const key of upstreamTree.keys()) if (key.startsWith("files/")) trackedFiles.add(key);
	}
	for (const key of trackedFiles) {
		const rel = key.slice("files/".length);
		try {
			assertRelativePath(rel, "files");
		} catch {
			continue;
		}
		if (isForbiddenSyncPath(rel)) continue;
		const full = path.resolve(agent.workspace, rel);
		if (fs.existsSync(full) && fs.lstatSync(full).isFile() && isInside(wsReal, realish(full))) {
			out.set(key, readSnapFile(full));
		}
	}

	// Local skills: start from installed local package skills, overlay agent-managed skills dir.
	// Skip external locked skills declared in `skills-lock.json` so they are synced via the lockfile, not as local-only diffs.
	const lockedSlugs = new Set<string>();
	for (const lockSnap of [baseTree.get(SKILLS_LOCK_FILE), upstreamTree?.get(SKILLS_LOCK_FILE)]) {
		if (!lockSnap?.text) continue;
		try {
			const parsed = JSON.parse(lockSnap.text) as { skills?: Record<string, unknown> };
			if (parsed?.skills && typeof parsed.skills === "object" && !Array.isArray(parsed.skills)) {
				for (const slug of Object.keys(parsed.skills)) lockedSlugs.add(slug);
			}
		} catch {}
	}
	const pkgSkillsDir = findInstalledSkillPackageDir(agent, origin.plugin);
	if (pkgSkillsDir) {
		const pkgSkillsMap = new Map<string, SnapFile>();
		walkTreeToMap(pkgSkillsDir, realish(pkgSkillsDir), "skills/", pkgSkillsMap);
		for (const [k, v] of pkgSkillsMap) {
			const slug = k.slice("skills/".length).split("/")[0];
			if (slug && lockedSlugs.has(slug)) continue;
			out.set(k, v);
		}
	}
	const ownSkills = agentSkillsDir(agent);
	if (fs.existsSync(ownSkills) && fs.statSync(ownSkills).isDirectory()) {
		const ownSkillsReal = realish(ownSkills);
		// Only overlay skills that belong to the bundle (tracked in base or upstream) so unrelated owner skills stay private.
		const trackedSkillSlugs = new Set<string>();
		for (const key of [...baseTree.keys(), ...(upstreamTree ? upstreamTree.keys() : [])]) {
			if (key.startsWith("skills/")) {
				const slug = key.slice("skills/".length).split("/")[0];
				if (slug) trackedSkillSlugs.add(slug);
			}
		}
		for (const slug of trackedSkillSlugs) {
			const dir = path.join(ownSkills, slug);
			if (fs.existsSync(dir) && fs.lstatSync(dir).isDirectory() && isInside(ownSkillsReal, realish(dir))) {
				walkTreeToMap(dir, ownSkillsReal, `skills/${slug}/`, out);
			}
		}
	}

	// Metadata files live inside Pine's config rather than workspace; mirror base so only upstream diffs surface.
	for (const name of METADATA_FILES) {
		const baseVal = baseTree.get(name);
		if (baseVal) out.set(name, baseVal);
	}

	return out;
}

function listUntrackedWorkspaceFiles(agent: AgentConfig, trackedKeys: Set<string>): string[] {
	if (!fs.existsSync(agent.workspace) || !fs.statSync(agent.workspace).isDirectory()) return [];
	const wsReal = realish(agent.workspace);
	const out: string[] = [];
	const walk = (cur: string, relPrefix: string) => {
		if (out.length >= MAX_UNTRACKED_FILES) return;
		for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (out.length >= MAX_UNTRACKED_FILES) return;
			const lower = entry.name.toLowerCase();
			if (entry.name.startsWith(".") || lower.endsWith(".lock") || EXCLUDED_UNTRACKED_SEGMENTS.has(lower)) continue;
			const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			if (isForbiddenSyncPath(rel)) continue;
			const full = path.join(cur, entry.name);
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink() || !isInside(wsReal, realish(full))) continue;
			if (st.isDirectory()) {
				walk(full, rel);
			} else if (st.isFile()) {
				const isTopInstruction = !relPrefix && (INSTRUCTION_FILES as readonly string[]).includes(entry.name);
				if (isTopInstruction || trackedKeys.has(`files/${rel}`)) continue;
				if (st.size > 512 * 1024) continue;
				const buf = fs.readFileSync(full);
				if (isBinaryBuffer(buf)) continue;
				out.push(rel);
			}
		}
	};
	walk(agent.workspace, "");
	return out;
}

function areaOf(syncPath: string): CatalogSyncArea {
	if ((INSTRUCTION_FILES as readonly string[]).includes(syncPath)) return "instructions";
	if (syncPath.startsWith("files/")) return "files";
	if (syncPath.startsWith("skills/")) return "skills";
	return "metadata";
}

function classify3Way(base: SnapFile | undefined, local: SnapFile | undefined, upstream: SnapFile | undefined): CatalogSyncState {
	const hasUpstream = upstream !== undefined;
	if (!hasUpstream && base === undefined) return "local-only";
	if (base === undefined) {
		if (upstream !== undefined && local === undefined) return "added-upstream";
		if (upstream !== undefined && local !== undefined) return sameSnap(local, upstream) ? "converged" : "both-modified";
		return "local-only";
	}
	if (upstream === undefined) {
		return "deleted-upstream";
	}
	if (local === undefined) {
		return sameSnap(base, upstream) ? "deleted-local" : "both-modified";
	}
	const localChanged = !sameSnap(base, local);
	const upstreamChanged = !sameSnap(base, upstream);
	if (!localChanged && !upstreamChanged) return "unchanged";
	if (localChanged && !upstreamChanged) return "local-only";
	if (!localChanged && upstreamChanged) return "upstream-only";
	return sameSnap(local, upstream) ? "converged" : "both-modified";
}

/** Pure TypeScript unified diff with 3 lines of context (zero external dependencies). */
export function unifiedDiff(fromLabel: string, toLabel: string, beforeText: string, afterText: string): string {
	if (beforeText === afterText) return "";
	const a = beforeText === "" ? [] : beforeText.replace(/\r\n/g, "\n").split("\n");
	const b = afterText === "" ? [] : afterText.replace(/\r\n/g, "\n").split("\n");
	if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
		return `--- ${fromLabel}\n+++ ${toLabel}\n@@ diff omitted (${a.length} -> ${b.length} lines) @@\n`;
	}

	const n = a.length;
	const m = b.length;
	// Standard LCS DP table (bounded to <= 1500x1500, ~9MB Int32Array max).
	const width = m + 1;
	const dp = new Int32Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i--) {
		const row = i * width;
		const nextRow = (i + 1) * width;
		for (let j = m - 1; j >= 0; j--) {
			dp[row + j] = a[i] === b[j] ? dp[nextRow + j + 1] + 1 : Math.max(dp[nextRow + j], dp[row + j + 1]);
		}
	}

	type Edit = { op: " " | "-" | "+"; line: string; aIdx: number; bIdx: number };
	const edits: Edit[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			edits.push({ op: " ", line: a[i], aIdx: i + 1, bIdx: j + 1 });
			i++;
			j++;
		} else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
			edits.push({ op: "-", line: a[i], aIdx: i + 1, bIdx: j + 1 });
			i++;
		} else {
			edits.push({ op: "+", line: b[j], aIdx: i + 1, bIdx: j + 1 });
			j++;
		}
	}
	while (i < n) {
		edits.push({ op: "-", line: a[i], aIdx: i + 1, bIdx: j + 1 });
		i++;
	}
	while (j < m) {
		edits.push({ op: "+", line: b[j], aIdx: i + 1, bIdx: j + 1 });
		j++;
	}

	const ctx = 3;
	const changedIdx: number[] = [];
	for (let k = 0; k < edits.length; k++) if (edits[k].op !== " ") changedIdx.push(k);
	if (!changedIdx.length) return "";

	const ranges: Array<[number, number]> = [];
	for (const idx of changedIdx) {
		const start = Math.max(0, idx - ctx);
		const end = Math.min(edits.length - 1, idx + ctx);
		const prev = ranges.at(-1);
		if (prev && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end);
		else ranges.push([start, end]);
	}

	const lines = [`--- ${fromLabel}`, `+++ ${toLabel}`];
	for (const [start, end] of ranges) {
		const slice = edits.slice(start, end + 1);
		const aCount = slice.filter((e) => e.op !== "+").length;
		const bCount = slice.filter((e) => e.op !== "-").length;
		const aStart = aCount === 0 ? Math.max(0, slice[0].aIdx - 1) : slice.find((e) => e.op !== "+")!.aIdx;
		const bStart = bCount === 0 ? Math.max(0, slice[0].bIdx - 1) : slice.find((e) => e.op !== "-")!.bIdx;
		lines.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
		for (const e of slice) lines.push(`${e.op}${e.line}`);
	}
	return `${lines.join("\n")}\n`;
}

function diffSnaps(pathLabel: string, fromTag: string, toTag: string, from: SnapFile | undefined, to: SnapFile | undefined): string | undefined {
	if (sameSnap(from, to)) return undefined;
	if (from?.binary || to?.binary) return `Binary files ${fromTag}/${pathLabel} and ${toTag}/${pathLabel} differ\n`;
	return unifiedDiff(`${fromTag}/${pathLabel}`, `${toTag}/${pathLabel}`, from?.text ?? "", to?.text ?? "");
}

function clipContent(snap: SnapFile | undefined): string | undefined {
	if (!snap || snap.binary || snap.text === undefined) return undefined;
	if (snap.text.length <= MAX_CONTENT_CHARS) return snap.text;
	return `${snap.text.slice(0, MAX_CONTENT_CHARS)}\n... [truncated ${snap.text.length - MAX_CONTENT_CHARS} chars]`;
}

interface ResolvedUpstream {
	bundleDir: string;
	validated: ValidatedAgentBundle;
	commit?: string;
	version?: string;
	cleanup: () => void;
}

async function resolveUpstreamForOrigin(cfg: PineConfig, origin: BundleProvenance, refresh: boolean): Promise<ResolvedUpstream> {
	let clonedDir: string | undefined;
	const cleanup = () => {
		if (clonedDir) fs.rmSync(clonedDir, { recursive: true, force: true });
	};
	try {
		if (origin.catalog && cfg.catalogs.some((c) => c.id === origin.catalog)) {
			if (refresh) await refreshCatalog(cfg, origin.catalog);
			const resolved = await resolveCatalogPlugin(cfg, origin.catalog, origin.plugin);
			if (resolved.sourceType === "git") {
				clonedDir = cloneGitBundle(resolved.bundleSource);
				const validated = validateAgentBundle(clonedDir);
				return {
					bundleDir: clonedDir,
					validated,
					commit: tryGitHead(clonedDir),
					version: validated.manifest.version ?? resolved.version,
					cleanup,
				};
			}
			const validated = validateAgentBundle(resolved.bundleSource);
			return {
				bundleDir: resolved.bundleSource,
				validated,
				commit: resolved.commit,
				version: validated.manifest.version ?? resolved.version,
				cleanup,
			};
		}

		// Fallback when origin came from a direct URL/path or its catalog was removed.
		if (isGitSource(origin.source)) {
			clonedDir = cloneGitBundle(origin.source);
			const validated = validateAgentBundle(clonedDir);
			return {
				bundleDir: clonedDir,
				validated,
				commit: tryGitHead(clonedDir),
				version: validated.manifest.version,
				cleanup,
			};
		}

		const localDir = path.resolve(expandHome(origin.source));
		if (!fs.existsSync(localDir)) {
			throw new CatalogNotFoundError(`origin source "${origin.source}" does not exist`);
		}
		const validated = validateAgentBundle(localDir);
		return {
			bundleDir: localDir,
			validated,
			commit: tryGitHead(localDir),
			version: validated.manifest.version,
			cleanup,
		};
	} catch (e) {
		cleanup();
		throw e;
	}
}

function getAgentOrThrow(cfg: PineConfig, agentId: string): AgentConfig {
	const id = agentId.trim();
	if (!Object.hasOwn(cfg.agents, id)) {
		throw new Error(`unknown agent "${id}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
	}
	return cfg.agents[id];
}

/**
 * Inspect 3-way sync status between an agent's baseline (`origin-base/`), its live local
 * workspace/skills, and its upstream catalog source (`origin.json`).
 */
export async function inspectCatalogSync(
	cfg: PineConfig,
	agentId: string,
	options: InspectCatalogSyncOptions = {},
): Promise<CatalogSyncStatus> {
	const agent = getAgentOrThrow(cfg, agentId);
	const origin = readAgentOrigin(agent);
	if (!origin) {
		throw new Error(`agent "${agent.id}" has no ${ORIGIN_FILE} (not installed from a catalog or bundle)`);
	}

	const baseTree = readOriginBaseTree(agent);
	let upstreamTree: Map<string, SnapFile> | undefined;
	let upstreamCommit: string | undefined;
	let upstreamVersion: string | undefined;
	let upstreamError: string | undefined;

	let resolved: ResolvedUpstream | undefined;
	try {
		resolved = await resolveUpstreamForOrigin(cfg, origin, options.refresh === true);
		upstreamTree = readUpstreamTree(resolved.bundleDir, resolved.validated, agent.workspace, cfg.home);
		upstreamCommit = resolved.commit;
		upstreamVersion = resolved.version;
	} catch (e) {
		upstreamError = errText(e);
	} finally {
		resolved?.cleanup();
	}

	const localTree = readLocalTree(agent, origin, baseTree, upstreamTree);
	const allKeys = new Set<string>([...baseTree.keys(), ...localTree.keys(), ...(upstreamTree ? upstreamTree.keys() : [])]);
	const filterSet = options.files?.length ? new Set(options.files.map((f) => f.trim()).filter(Boolean)) : undefined;

	const files: CatalogSyncFileEntry[] = [];
	let hasLocalChanges = false;
	let hasUpstreamChanges = false;

	for (const key of [...allKeys].sort((a, b) => a.localeCompare(b))) {
		const base = baseTree.get(key);
		const local = localTree.get(key);
		const upstream = upstreamTree ? upstreamTree.get(key) : base;
		const state: CatalogSyncState = upstreamTree
			? classify3Way(base, local, upstream)
			: sameSnap(base, local)
				? "unchanged"
				: local === undefined
					? "deleted-local"
					: "local-only";

		if (state === "local-only" || state === "both-modified" || state === "deleted-local") hasLocalChanges = true;
		if (state === "upstream-only" || state === "both-modified" || state === "added-upstream" || state === "deleted-upstream") {
			hasUpstreamChanges = true;
		}

		if (filterSet && !filterSet.has(key)) continue;

		const binary = Boolean(base?.binary || local?.binary || upstream?.binary);
		const entry: CatalogSyncFileEntry = {
			path: key,
			area: areaOf(key),
			state,
			...(binary ? { binary: true } : {}),
		};
		if (options.includeDiff === true) {
			const localDiff = diffSnaps(key, "base", "local", base, local);
			const upstreamDiff = upstreamTree ? diffSnaps(key, "base", "upstream", base, upstream) : undefined;
			if (localDiff) entry.localDiff = localDiff;
			if (upstreamDiff) entry.upstreamDiff = upstreamDiff;
		}
		if (options.includeContents === true && !binary) {
			const b = clipContent(base);
			const l = clipContent(local);
			const u = upstreamTree ? clipContent(upstream) : undefined;
			if (b !== undefined) entry.baseContent = b;
			if (l !== undefined) entry.localContent = l;
			if (u !== undefined) entry.upstreamContent = u;
		}
		files.push(entry);
	}

	const upToDate = upstreamError
		? false
		: !hasUpstreamChanges && (upstreamCommit === undefined || origin.commit === undefined || upstreamCommit === origin.commit);

	return {
		agentId: agent.id,
		origin,
		...(upstreamCommit ? { upstreamCommit } : {}),
		...(upstreamVersion ? { upstreamVersion } : {}),
		...(upstreamError ? { upstreamError } : {}),
		upToDate,
		hasLocalChanges,
		hasUpstreamChanges,
		files,
		untrackedWorkspaceFiles: listUntrackedWorkspaceFiles(agent, allKeys),
	};
}

/**
 * Advance `<agentDir>/origin.json` and `<agentDir>/origin-base/` to the current upstream revision
 * after the owner has reviewed and applied a 3-way merge pull.
 */
export async function advanceCatalogBase(
	cfg: PineConfig,
	agentId: string,
	options: AdvanceCatalogBaseOptions = {},
): Promise<AdvanceCatalogBaseResult> {
	const agent = getAgentOrThrow(cfg, agentId);
	const origin = readAgentOrigin(agent);
	if (!origin) {
		throw new Error(`agent "${agent.id}" has no ${ORIGIN_FILE} (not installed from a catalog or bundle)`);
	}

	const resolved = await resolveUpstreamForOrigin(cfg, origin, options.refresh === true);
	try {
		scanBundleForHardcodedSecrets(resolved.bundleDir, resolved.validated);

		let skillsUpdated = false;
		if (options.syncSkills === true && (resolved.validated.skills.length > 0 || resolved.validated.lockedSkills.length > 0)) {
			const pkgStageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pine-sync-pkg-"));
			const store = storeDir(cfg, agent);
			const backupPkg = path.join(pkgStageRoot, "prev-pkg");
			let existingPkgDir: string | undefined;
			let uninstalledSource: string | undefined;
			try {
				const pkgStage = path.join(pkgStageRoot, resolved.validated.manifest.name);
				fs.mkdirSync(pkgStage, { recursive: true, mode: 0o700 });
				fs.writeFileSync(path.join(pkgStage, "plugin.json"), readOrSynthesizePluginJson(resolved.bundleDir, resolved.validated.manifest), { mode: 0o600 });
				const pkgSkillsDir = path.join(pkgStage, "skills");
				stageValidatedSkills(resolved.bundleDir, resolved.validated, pkgSkillsDir);
				const bundledSlugs = new Set(resolved.validated.skills.map((s) => path.basename(s.dir)));
				const bundledNames = new Set(resolved.validated.skills.map((s) => s.name));
				const pendingLocked = resolved.validated.lockedSkills.filter((l) => !bundledSlugs.has(l.name) && !bundledNames.has(l.name));
				stageLockedSkills(pendingLocked, pkgSkillsDir);
				const proposal = await propose(pkgStage);
				const prevAt = path.resolve(store, proposal.source);
				if (fs.existsSync(prevAt)) {
					existingPkgDir = prevAt;
					copyDirRecursive(prevAt, backupPkg);
					await uninstall(cfg, proposal.source, agent).catch(() => undefined);
					uninstalledSource = proposal.source;
				}
				await install(cfg, proposal, agent);
				skillsUpdated = true;
			} catch (e) {
				if (uninstalledSource && existingPkgDir && fs.existsSync(backupPkg)) {
					const restoreStage = path.join(pkgStageRoot, "restore", path.basename(existingPkgDir));
					copyDirRecursive(backupPkg, restoreStage);
					const restoreProposal = await propose(restoreStage).catch(() => undefined);
					if (restoreProposal) await install(cfg, restoreProposal, agent).catch(() => undefined);
				}
				throw e;
			} finally {
				fs.rmSync(pkgStageRoot, { recursive: true, force: true });
			}
		}

		// Atomically replace `origin-base/` using a sibling staging dir + backup swap.
		const originBaseDir = path.join(agent.dir, ORIGIN_BASE_DIR);
		const tmpBase = path.join(agent.dir, `${ORIGIN_BASE_DIR}.${process.pid}.tmp`);
		const backupBase = path.join(agent.dir, `${ORIGIN_BASE_DIR}.${process.pid}.bak`);
		fs.rmSync(tmpBase, { recursive: true, force: true });
		fs.rmSync(backupBase, { recursive: true, force: true });
		try {
			snapshotOriginBase(resolved.bundleDir, resolved.validated, tmpBase, agent.workspace, cfg.home);
			if (fs.existsSync(originBaseDir)) fs.renameSync(originBaseDir, backupBase);
			fs.renameSync(tmpBase, originBaseDir);
			fs.rmSync(backupBase, { recursive: true, force: true });
		} catch (e) {
			fs.rmSync(tmpBase, { recursive: true, force: true });
			if (!fs.existsSync(originBaseDir) && fs.existsSync(backupBase)) {
				fs.renameSync(backupBase, originBaseDir);
			}
			throw e;
		}

		const updatedOrigin: BundleProvenance = {
			...origin,
			...(resolved.version ? { version: resolved.version } : {}),
			...(resolved.commit ? { commit: resolved.commit } : {}),
			updatedAt: new Date().toISOString(),
		};
		writeAtomicJson(path.join(agent.dir, ORIGIN_FILE), updatedOrigin);

		return {
			agentId: agent.id,
			origin: updatedOrigin,
			...(origin.commit ? { previousCommit: origin.commit } : {}),
			skillsUpdated,
		};
	} finally {
		resolved.cleanup();
	}
}

/**
 * Build a clean, validated, secret-free Agent Plugins bundle directory from `<agentDir>/origin-base/`
 * (optionally overlaying selected normalized local workspace files) ready to review and contribute
 * back to an upstream catalog repository via PR.
 */
export async function stageUpstreamBundle(
	cfg: PineConfig,
	agentId: string,
	outDir: string,
	options: StageUpstreamOptions = {},
): Promise<StageUpstreamResult> {
	const agent = getAgentOrThrow(cfg, agentId);
	const origin = readAgentOrigin(agent);
	if (!origin) {
		throw new Error(`agent "${agent.id}" has no ${ORIGIN_FILE} (not installed from a catalog or bundle)`);
	}
	const baseDir = path.join(agent.dir, ORIGIN_BASE_DIR);
	if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
		throw new Error(`agent "${agent.id}" is missing ${ORIGIN_BASE_DIR}/ snapshot`);
	}

	const rawOut = outDir.trim();
	if (!rawOut || rawOut.includes("\0")) throw new Error("valid outDir required");
	const targetOut = rawOut.startsWith("~") || path.isAbsolute(rawOut)
		? path.resolve(expandHome(rawOut))
		: path.resolve(agent.workspace, rawOut);
	if (isInside(realish(cfg.home), realish(targetOut)) && !isInside(realish(agent.workspace), realish(targetOut))) {
		throw new Error("cannot stage upstream bundle inside pine's home outside the agent workspace");
	}
	if (fs.existsSync(targetOut) && fs.readdirSync(targetOut).length > 0) {
		throw new Error(`destination directory "${targetOut}" already exists and is not empty`);
	}

	const baseTree = readOriginBaseTree(agent);
	const localTree = readLocalTree(agent, origin, baseTree);
	const includeLocal = options.includeLocal !== false;
	const filterSet = options.files?.length ? new Set(options.files.map((f) => f.trim()).filter(Boolean)) : undefined;
	const envSecrets = collectEnvSecrets(cfg, agent);
	const wsReal = realish(agent.workspace);

	const writeStagedFile = (relBundlePath: string, snap: SnapFile, normalize: boolean) => {
		assertRelativePath(relBundlePath, "bundle");
		if (isForbiddenSyncPath(relBundlePath)) {
			throw new Error(`refused upstream staging: "${relBundlePath}" is forbidden`);
		}
		const dst = path.resolve(targetOut, relBundlePath);
		fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
		if (snap.binary || snap.text === undefined) {
			fs.writeFileSync(dst, snap.buf, { mode: 0o600 });
		} else {
			const normalized = normalize ? normalizeExportText(snap.text, cfg, agent) : snap.text;
			scanTextForSecrets(normalized, relBundlePath, envSecrets);
			fs.writeFileSync(dst, normalized, { mode: 0o600 });
		}
	};

	const stagedFiles: string[] = [];
	const overlayedLocal: string[] = [];

	fs.mkdirSync(targetOut, { recursive: true, mode: 0o700 });
	try {
		// 1. Write baseline `origin-base/` reconstructed into Agent Plugins bundle layout.
		for (const [key, baseSnap] of baseTree) {
			let snap = baseSnap;
			let isLocalOverlay = false;
			if (includeLocal && (areaOf(key) === "instructions" || areaOf(key) === "files" || areaOf(key) === "skills")) {
				const allow = !filterSet || filterSet.has(key);
				const localSnap = localTree.get(key);
				if (allow && localSnap && !sameSnap(baseSnap, localSnap)) {
					snap = localSnap;
					isLocalOverlay = true;
					overlayedLocal.push(key);
				}
			}

			let bundleRel: string;
			let normalize = false;
			if (key === "plugin.json" || key === "mcp.json" || key === SKILLS_LOCK_FILE) {
				bundleRel = key;
			} else if (key === "agent-template.json") {
				bundleRel = PINE_TEMPLATE_REL;
			} else if ((INSTRUCTION_FILES as readonly string[]).includes(key)) {
				bundleRel = `${PINE_EXTENSION_KEY}/${key}`;
				normalize = true;
			} else if (key.startsWith("files/")) {
				bundleRel = `${PINE_EXTENSION_KEY}/${key}`;
				normalize = true;
			} else if (key.startsWith("skills/")) {
				bundleRel = key;
				normalize = isLocalOverlay;
			} else {
				continue;
			}
			writeStagedFile(bundleRel, snap, normalize);
			stagedFiles.push(bundleRel);
		}

		// 2. Allow explicitly named new local files (e.g. `files/new-runbook.md` or `SOUL.md`) when listed in `options.files`.
		if (includeLocal && filterSet) {
			for (const req of filterSet) {
				if (baseTree.has(req)) continue;
				if ((INSTRUCTION_FILES as readonly string[]).includes(req)) {
					const full = path.join(agent.workspace, req);
					if (!fs.existsSync(full) || !fs.lstatSync(full).isFile() || !isInside(wsReal, realish(full))) {
						throw new Error(`requested local file "${req}" not found in workspace`);
					}
					const bundleRel = `${PINE_EXTENSION_KEY}/${req}`;
					writeStagedFile(bundleRel, readSnapFile(full), true);
					stagedFiles.push(bundleRel);
					overlayedLocal.push(req);
				} else if (req.startsWith("files/")) {
					const rel = req.slice("files/".length);
					assertRelativePath(rel, "files");
					if (isForbiddenSyncPath(rel)) throw new Error(`refused upstream staging: "${req}" is forbidden`);
					const full = path.resolve(agent.workspace, rel);
					if (!fs.existsSync(full) || !fs.lstatSync(full).isFile() || !isInside(wsReal, realish(full))) {
						throw new Error(`requested local file "${req}" not found in workspace`);
					}
					const bundleRel = `${PINE_EXTENSION_KEY}/${req}`;
					writeStagedFile(bundleRel, readSnapFile(full), true);
					stagedFiles.push(bundleRel);
					overlayedLocal.push(req);
				} else {
					throw new Error(`unsupported upstream file path "${req}" (expected AGENTS.md, SOUL.md, TOOLS.md, or files/<path>)`);
				}
			}
		}

		// 3. Validate the staged bundle against Agent Plugins spec + secret patterns.
		const validated = validateAgentBundle(targetOut);
		scanBundleForHardcodedSecrets(targetOut, validated);
		const requiredEnv = collectBundleRequiredEnv(validated);

		return {
			agentId: agent.id,
			outDir: targetOut,
			files: stagedFiles.sort(),
			overlayedLocal: overlayedLocal.sort(),
			skills: validated.skills.map((s) => s.name),
			requiredEnv,
			pluginName: validated.manifest.name,
			...(validated.manifest.version ? { version: validated.manifest.version } : {}),
		};
	} catch (e) {
		fs.rmSync(targetOut, { recursive: true, force: true });
		throw e;
	}
}
