// Agent Plugins 1.1.0 bundle export and import.
//
// Exports a Pine agent as a portable, secret-free Agent Plugins Specification v1.1.0 directory
// (`plugin.json`, `skills/<name>/SKILL.md`, optional `mcp.json`, and the `dev.pmndre.pine/`
// extension namespace) and imports a bundle from a local directory or git URL into a Pine home.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { AGENT_TOOLS, checkAgentId, reloadAgent, THINKING } from "./admin.ts";
import { createAgent, instructionsWith } from "./agent-admin.ts";
import { type AgentConfig, agentSkillsDir, mainAgentId, type McpServerConfig, MODES, ownText, type PineConfig, purposeOf } from "./config.ts";
import {
	AGENT_PLUGIN_MCP_SCHEMA,
	AGENT_PLUGIN_MCP_SCHEMA_1_0,
	AGENT_PLUGIN_MCP_SCHEMAS,
	AGENT_PLUGIN_SCHEMA,
	AGENT_PLUGIN_SCHEMA_1_0,
	AGENT_PLUGIN_SCHEMAS,
	agentPluginSchemaMajorMinor,
	install,
	isAgentPluginMcpSchema,
	isAgentPluginSchema,
	listExtensions,
	propose,
	storeDir,
} from "./extensions.ts";
import { setEnv } from "./env-file.ts";
import { editJson } from "./mcp-config.ts";
import { localTarget } from "./net.ts";
import { isInside, realish } from "./security.ts";
import { errText, expandHome } from "./util.ts";
import { cleanZipName, extractZipToDir, type ZipEntry } from "./zip.ts";

export {
	AGENT_PLUGIN_MCP_SCHEMA,
	AGENT_PLUGIN_MCP_SCHEMA_1_0,
	AGENT_PLUGIN_MCP_SCHEMAS,
	AGENT_PLUGIN_SCHEMA,
	AGENT_PLUGIN_SCHEMA_1_0,
	AGENT_PLUGIN_SCHEMAS,
};
export const PINE_EXTENSION_KEY = "dev.pmndre.pine";
export const PINE_TEMPLATE_REL = "dev.pmndre.pine/agent-template.json";
export const DISABLED_IMPORTS_FILE = "imported-disabled.json";
export const ORIGIN_FILE = "origin.json";
export const ORIGIN_BASE_DIR = "origin-base";
export const ATTACHED_PLUGINS_FILE = "attached-plugins.json";
export const SKILLS_LOCK_FILE = "skills-lock.json";

/** Git config flags that disable hooks, filters, submodules, symlinks, and external protocols (zero code execution). */
export const SAFE_GIT_ARGS: readonly string[] = [
	"-c",
	"core.hooksPath=/dev/null",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.symlinks=false",
	"-c",
	"submodule.recurse=false",
	"-c",
	"protocol.ext.allow=never",
	"-c",
	"filter.lfs.process=",
	"-c",
	"filter.lfs.smudge=cat",
	"-c",
	"filter.lfs.clean=cat",
];

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const GITLAB_REPO_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const MAX_LOCKED_SKILLS = 32;
const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}|(?<!\\)(?<!\$)\$([A-Z_][A-Z0-9_]*)\b/g;
const BUILTIN_VARS = new Set(["PINE_WORKSPACE", "PINE_HOME", "PINE_ROOT", "PLUGIN_ROOT", "PLUGIN_DATA"]);
const SENSITIVE_KEY_RE = /(?:TOKEN|SECRET|API_?KEY|PRIVATE_?KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL|BEARER)/i;

const SECRET_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
	{ name: "secret key (sk-...)", re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/ },
	{ name: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
	{ name: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
	{ name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
	{ name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
	{ name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
	{ name: "private key block", re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
	{ name: "literal Bearer token", re: /\bBearer\s+(?!\$\{)[A-Za-z0-9._~+/=-]{20,}\b/ },
	{ name: "literal secret assignment", re: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|private[_-]?key)\s*[:=]\s*["']?(?!\$\{)[A-Za-z0-9._/+=-]{12,}["']?/i },
];

export interface PineBundleExtension {
	schemaVersion: number;
	template?: string;
	workspaceFiles?: string[];
	includedFiles?: string[];
	[key: string]: unknown;
}

export interface AgentPluginManifest {
	$schema: string;
	name: string;
	version?: string;
	description?: string;
	extensions?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface PineAgentTemplate {
	tools?: string[];
	color?: string;
	notify?: boolean;
	model?: string;
	thinking?: string;
	mode?: string;
	sources: Array<Record<string, unknown>>;
	routes: Array<Record<string, unknown>>;
	schedules: Array<Record<string, unknown>>;
	requiredEnv: string[];
}

export interface McpJsonFile {
	mcpServers: Record<string, McpServerConfig>;
	[key: string]: unknown;
}

export type LockedSkillSourceType = "github" | "gitlab" | "git";

export interface LockedSkillEntry {
	name: string;
	source: string;
	sourceType: LockedSkillSourceType;
	cloneUrl: string;
	skillPath?: string;
	ref?: string;
	commit?: string;
	computedHash?: string;
}

export interface LockedSkillSummary {
	name: string;
	source: string;
	sourceType: LockedSkillSourceType;
	skillPath?: string;
	ref?: string;
	commit?: string;
}

export interface ValidatedAgentBundle {
	root: string;
	manifest: AgentPluginManifest;
	pineExtension?: PineBundleExtension;
	template?: PineAgentTemplate;
	mcp?: McpJsonFile;
	/** True when `mcp` was loaded from root `mcp.json` alongside a strict root `plugin.json`. */
	mcpStrict?: boolean;
	skills: Array<{ name: string; dir: string }>;
	/** External pinned skill dependencies declared in root `skills-lock.json`. */
	lockedSkills: LockedSkillEntry[];
	/** Unsupported Claude/Codex component types detected in the bundle (e.g. `"hooks"`, `"commands"`, `"agents"`, `"LSP servers"`). */
	ignoredComponents: string[];
	/** Non-fatal conformance/compatibility warnings (isolated MCP servers, ignored components, empty installable payload). */
	warnings: string[];
}

export interface ExportAgentOptions {
	/** Extra workspace-relative files or directories to copy under `dev.pmndre.pine/files/`. */
	include?: string[];
	/** Include workspace `SOUL.md` (default `true`). */
	includeSoul?: boolean;
	/** Include workspace `TOOLS.md` (default `true`). */
	includeTools?: boolean;
	/** Include workspace `MEMORY.md` (default `false`; never exported unless explicitly requested). */
	includeMemory?: boolean;
	/** Include agent `sources`, `routes`, and `schedules` in `agent-template.json` (default `true`, imported disabled). */
	includeAutomations?: boolean;
	/** Include model, thinking, mode, tools, color, and notify defaults in `agent-template.json` (default `true`). */
	includeDefaults?: boolean;
	/** Subset of agent-scoped skill slugs to export (default: all available). */
	skills?: string[];
	/** Subset of agent-scoped MCP server names to export (default: all available). */
	mcpServers?: string[];
	/** Subset of agent automations to export when `includeAutomations !== false` (default: all available). */
	automations?: {
		sources?: string[];
		routes?: string[];
		schedules?: string[];
	};
	/** Semver version for `plugin.json` (default `"1.0.0"`). */
	version?: string;
}

export interface ExportWorkspaceFileInfo {
	name: "AGENTS.md" | "SOUL.md" | "TOOLS.md" | "MEMORY.md";
	exists: boolean;
	bytes: number;
	required: boolean;
	defaultIncluded: boolean;
}

export interface ExportMcpItem {
	name: string;
	requiredEnv: string[];
}

export interface ExportAutomationItem {
	kind: "source" | "route" | "schedule";
	name: string;
	requiredEnv: string[];
}

export interface AgentExportInventory {
	agentId: string;
	filename: string;
	description?: string;
	workspaceFiles: ExportWorkspaceFileInfo[];
	skills: string[];
	mcpServers: ExportMcpItem[];
	automations: ExportAutomationItem[];
	defaults: {
		model?: string;
		mode: string;
		thinking: string;
		toolCount: number;
	};
}

export interface ExportAgentResult {
	agentId: string;
	outDir: string;
	manifest: AgentPluginManifest;
	skills: string[];
	mcpServers: string[];
	workspaceFiles: string[];
	includedFiles: string[];
	automations: DisabledItems;
	requiredEnv: string[];
}

export interface ExportAgentPreviewResult extends Omit<ExportAgentResult, "outDir"> {
	filename: string;
	description?: string;
	version: string;
	dryRun: true;
}

export interface ExportAgentZipResult {
	filename: string;
	entries: ZipEntry[];
	result: Omit<ExportAgentResult, "outDir">;
}

export type BundleKind = "agent" | "plugin";

export interface BundleProvenance {
	catalog?: string;
	source: string;
	plugin: string;
	version?: string;
	commit?: string;
	importedAt: string;
	updatedAt?: string;
	kind: BundleKind;
}

export interface ValidateAgentBundleOptions {
	/** Fallback manifest metadata for inline marketplace plugins (`strict: false`) that omit `plugin.json`. */
	fallbackManifest?: { name: string; version?: string; description?: string };
	/** Explicit relative skill directories declared by a marketplace entry (e.g. `["./skills/xlsx"]`). */
	skillDirs?: string[];
}

export interface ImportAgentOptions {
	/** Target agent id (overrides derived id from `plugin.json` `name`). */
	id?: string;
	/** Validate and return the import plan without writing any files. */
	dryRun?: boolean;
	/** Secret/env values to save into `<home>/.env` before importing (ignored on `dryRun`, restricted to `requiredEnv`). */
	env?: Record<string, string>;
	/** Called with accepted secret values before reload/logging so live redaction covers them immediately. */
	onSecrets?: (values: string[]) => void;
	/** Provenance metadata recorded in `<agentDir>/origin.json` (synthesized from source + manifest when omitted). */
	provenance?: Partial<BundleProvenance>;
	/** Optional bundle validation overrides (e.g. inline marketplace skills). */
	validateOptions?: ValidateAgentBundleOptions;
}

export interface AttachPluginOptions {
	/** Target existing agent id (defaults to the main agent). */
	agentId?: string;
	/** Validate and return the attach plan without writing any files. */
	dryRun?: boolean;
	/** Secret/env values to save into `<home>/.env` before attaching (ignored on `dryRun`, restricted to `requiredEnv`). */
	env?: Record<string, string>;
	/** Called with accepted secret values before reload/logging so live redaction covers them immediately. */
	onSecrets?: (values: string[]) => void;
	/** Provenance metadata recorded in `<agentDir>/attached-plugins.json`. */
	provenance?: BundleProvenance;
	/** Optional bundle validation overrides (e.g. inline marketplace skills). */
	validateOptions?: ValidateAgentBundleOptions;
}

export interface AttachPluginResult {
	agentId: string;
	plugin: string;
	version?: string;
	description?: string;
	skills: string[];
	lockedSkills?: LockedSkillSummary[];
	mcpServers: string[];
	requiredEnv: string[];
	missingEnv: string[];
	warnings?: string[];
	ignoredComponents?: string[];
	dryRun: boolean;
}

export interface AttachedPluginRecord {
	plugin: string;
	version?: string;
	description?: string;
	skills: string[];
	mcpServers: string[];
	requiredEnv: string[];
	provenance: BundleProvenance;
	attachedAt: string;
}

export interface DisabledItems {
	sources: string[];
	routes: string[];
	schedules: string[];
}

export interface ImportAgentResult {
	id: string;
	description?: string;
	version?: string;
	workspace: string;
	skills: string[];
	lockedSkills?: LockedSkillSummary[];
	mcpServers: string[];
	requiredEnv: string[];
	missingEnv: string[];
	disabledItems: DisabledItems;
	warnings?: string[];
	ignoredComponents?: string[];
	dryRun: boolean;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Normalize and validate a relative path inside a root; rejects absolute paths, backslashes, NUL bytes, and `..`. */
export function assertRelativePath(rel: string, label: string): string {
	if (typeof rel !== "string" || !rel.trim()) throw new Error(`${label}: path must be a non-empty relative path`);
	if (rel.includes("\0") || rel.includes("\\")) throw new Error(`${label}: invalid characters in path "${rel}"`);
	if (path.isAbsolute(rel) || rel.startsWith("/") || rel.startsWith("~")) throw new Error(`${label}: absolute path "${rel}" is not allowed`);
	const parts = rel.split("/").filter((p) => p !== "" && p !== ".");
	if (!parts.length || parts.some((p) => p === "..")) throw new Error(`${label}: path "${rel}" escapes root`);
	return parts.join("/");
}

/** Resolve `rel` inside `root` and ensure neither `rel` nor any existing symlink escapes `root`. */
export function resolveConfined(root: string, rel: string, label: string): string {
	const clean = assertRelativePath(rel, label);
	const rootReal = realish(root);
	const resolved = path.resolve(root, clean);
	if (!isInside(rootReal, realish(resolved))) throw new Error(`${label}: path "${rel}" escapes root`);
	// Walk every existing prefix so an intermediate symlink escaping root is caught even when the target does not exist.
	let cur = root;
	for (const seg of clean.split("/")) {
		cur = path.join(cur, seg);
		let st: fs.Stats;
		try {
			st = fs.lstatSync(cur);
		} catch {
			break;
		}
		if (st.isSymbolicLink()) {
			const linkTarget = path.resolve(path.dirname(cur), fs.readlinkSync(cur));
			if (!isInside(rootReal, realish(linkTarget)) || !isInside(rootReal, realish(cur))) {
				throw new Error(`${label}: symlink "${rel}" escapes root`);
			}
		}
	}
	return resolved;
}

/** Verify no symlink anywhere inside `root` (skipping `.git`) points outside `root`. */
function assertNoEscapingSymlinks(root: string): void {
	const rootReal = realish(root);
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === ".git") continue;
			const full = path.join(dir, entry.name);
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink()) {
				const linkTarget = path.resolve(path.dirname(full), fs.readlinkSync(full));
				if (!isInside(rootReal, realish(linkTarget)) || !isInside(rootReal, realish(full))) {
					throw new Error(`symlink "${path.relative(root, full)}" escapes plugin root`);
				}
			} else if (st.isDirectory()) {
				walk(full);
			}
		}
	};
	walk(root);
}

function readEnvFile(file: string): Record<string, string> {
	if (!fs.existsSync(file)) return {};
	try {
		return parseEnv(fs.readFileSync(file, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

export function collectEnvSecrets(cfg: PineConfig, agent: AgentConfig): Map<string, string> {
	const secrets = new Map<string, string>();
	for (const file of [path.join(cfg.home, ".env"), path.join(agent.dir, ".env"), path.join(agent.workspace, ".env")]) {
		for (const [k, v] of Object.entries(readEnvFile(file))) {
			if (typeof v === "string" && v.length >= 6) secrets.set(v, k);
		}
	}
	return secrets;
}

/** Refuse export if `text` contains an obvious secret token or any literal value from `.env`. */
export function scanTextForSecrets(text: string, label: string, envSecrets: Map<string, string>): void {
	for (const { name, re } of SECRET_PATTERNS) {
		if (re.test(text)) throw new Error(`refused export: ${label} contains a potential secret (${name})`);
	}
	for (const [val, envKey] of envSecrets) {
		if (text.includes(val)) throw new Error(`refused export: ${label} contains the value of .env variable ${envKey}`);
	}
}

export function isBinaryBuffer(buf: Buffer): boolean {
	const sample = buf.subarray(0, Math.min(buf.length, 8192));
	return sample.includes(0);
}

function isForbiddenExportSegment(seg: string, includeMemory: boolean): boolean {
	const lower = seg.toLowerCase();
	if (lower === ".env" || lower.startsWith(".env.")) return true;
	if (lower === "user.md") return true;
	if (!includeMemory && lower === "memory.md") return true;
	if (lower === "sessions" || lower === "auth.json" || lower === ".git") return true;
	if (lower.startsWith("oauth") || lower.endsWith(".pem") || lower.endsWith(".key")) return true;
	return false;
}

function assertNotForbiddenPath(rel: string, includeMemory: boolean, label: string): void {
	for (const seg of rel.split("/")) {
		if (isForbiddenExportSegment(seg, includeMemory)) {
			throw new Error(`${label}: "${rel}" is forbidden from agent export`);
		}
	}
}

function replaceAllLongest(text: string, pairs: Array<[from: string, to: string]>): string {
	let out = text;
	const sorted = pairs.filter(([a]) => a.length > 0).sort((a, b) => b[0].length - a[0].length);
	for (const [from, to] of sorted) {
		if (out.includes(from)) out = out.split(from).join(to);
	}
	return out;
}

export function normalizeExportText(text: string, cfg: PineConfig, agent: AgentConfig): string {
	const pairs: Array<[string, string]> = [];
	for (const w of new Set([agent.workspace, realish(agent.workspace)])) pairs.push([w, "${PINE_WORKSPACE}"]);
	for (const h of new Set([cfg.home, realish(cfg.home)])) pairs.push([h, "${PINE_HOME}"]);
	return replaceAllLongest(text, pairs);
}

export function resolveImportText(text: string, workspace: string, home: string): string {
	return text.split("${PINE_WORKSPACE}").join(workspace).split("${PINE_HOME}").join(home);
}

const PATH_PLACEHOLDER_RE = /\$\{(PINE_WORKSPACE|PINE_HOME|PLUGIN_ROOT|PLUGIN_DATA)\}((?:[/\\](?:(?!\$\{)[^\s"'`/\\])*)*)/g;

/**
 * Resolve built-in path placeholders (`${PINE_WORKSPACE}`, `${PINE_HOME}`, `${PLUGIN_ROOT}`,
 * `${PLUGIN_DATA}`) and normalize any following path separators to `sep` (default `path.sep`),
 * so bundles authored with POSIX `/` or Windows `\` resolve to native paths on every OS.
 */
export function resolvePathPlaceholders(text: string, vars: Record<string, string>, sep = path.sep): string {
	const joinResolved = (base: string, tail: string): string => {
		if (!tail) return base;
		const normalizedTail = tail.replace(/[/\\]+/g, sep);
		return base.endsWith("/") || base.endsWith("\\") ? `${base}${normalizedTail.slice(1)}` : `${base}${normalizedTail}`;
	};
	for (const [name, base] of Object.entries(vars)) {
		const token = `\${${name}}`;
		if (text === token) return base;
		if (text.startsWith(token) && (text[token.length] === "/" || text[token.length] === "\\")) {
			const tail = text.slice(token.length);
			if (!tail.includes("${")) return joinResolved(base, tail);
		}
	}
	return text.replace(PATH_PLACEHOLDER_RE, (match, name: string, tail: string) => {
		const base = vars[name];
		return base === undefined ? match : joinResolved(base, tail);
	});
}

/** Extract env variable names from `${VAR}` / `$VAR` references and normalize bare `$VAR` to `${VAR}`. */
function collectAndNormalizeEnvRefs(value: unknown, required: Set<string>): unknown {
	if (typeof value === "string") {
		return value.replace(ENV_REF_RE, (match, braced: string | undefined, bare: string | undefined) => {
			const name = braced ?? bare;
			if (!name) return match;
			if (!BUILTIN_VARS.has(name)) required.add(name);
			return bare ? `\${${bare}}` : match;
		});
	}
	if (Array.isArray(value)) return value.map((item) => collectAndNormalizeEnvRefs(item, required));
	if (isPlainObject(value)) {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, collectAndNormalizeEnvRefs(v, required)]));
	}
	return value;
}

/** Collect env variable names referenced anywhere in a value (without modifying it). */
function collectEnvRefs(value: unknown, required: Set<string>): void {
	if (typeof value === "string") {
		for (const m of value.matchAll(ENV_REF_RE)) {
			const name = m[1] ?? m[2];
			if (name && !BUILTIN_VARS.has(name)) required.add(name);
		}
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectEnvRefs(item, required);
		return;
	}
	if (isPlainObject(value)) {
		for (const v of Object.values(value)) collectEnvRefs(v, required);
	}
}

/** Normalize paths and resolve placeholders inside a JSON structure. */
function mapStrings(value: unknown, fn: (s: string) => string): unknown {
	if (typeof value === "string") return fn(value);
	if (Array.isArray(value)) return value.map((item) => mapStrings(item, fn));
	if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
	return value;
}

/** Ensure `${VAR}` references whose key is absent from `.env` use `${VAR:-}` so `loadConfig()` succeeds cleanly. */
function makeMissingEnvSoft(value: unknown, presentEnv: Set<string>): unknown {
	return mapStrings(value, (s) =>
		s.replace(ENV_REF_RE, (match, braced: string | undefined, bare: string | undefined) => {
			const name = braced ?? bare;
			if (!name || BUILTIN_VARS.has(name)) return match;
			if (presentEnv.has(name)) return bare ? `\${${bare}}` : match;
			if (braced && match.includes(":-")) return match;
			return `\${${name}:-}`;
		}),
	);
}

/** Validate that any `${PLUGIN_ROOT}/...` or `${PLUGIN_DATA}/...` reference does not attempt `..` path traversal. */
function assertNoPluginRootEscape(value: unknown, label: string): void {
	if (typeof value === "string") {
		for (const token of ["${PLUGIN_ROOT}", "${PLUGIN_DATA}"] as const) {
			let start = 0;
			while (true) {
				const idx = value.indexOf(token, start);
				if (idx < 0) break;
				const after = value.slice(idx + token.length);
				if (after.startsWith("/") || after.startsWith("\\")) {
					const tail = after.slice(1);
					if (tail) assertRelativePath(tail, `${label} (${token})`);
				}
				start = idx + token.length;
			}
		}
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) assertNoPluginRootEscape(item, label);
		return;
	}
	if (isPlainObject(value)) {
		for (const [k, v] of Object.entries(value)) assertNoPluginRootEscape(v, `${label}.${k}`);
	}
}

const PLUGIN_PLACEHOLDER_RE = /\$\{(?:PLUGIN_ROOT|PLUGIN_DATA)\}/;

function containsPluginPlaceholder(value: unknown): boolean {
	if (typeof value === "string") return PLUGIN_PLACEHOLDER_RE.test(value);
	if (Array.isArray(value)) return value.some((item) => containsPluginPlaceholder(item));
	if (isPlainObject(value)) return Object.values(value).some((v) => containsPluginPlaceholder(v));
	return false;
}

/**
 * Expand path placeholders on a single MCP server entry.
 * In Agent Plugins strict mode (`mcp.json` with root `plugin.json`), `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`
 * expand only in `args`, `env` values, and `cwd`; in third-party `.mcp.json` mode, `command` and other
 * fields also expand them for ecosystem compatibility.
 */
export function resolveMcpServerPlaceholders(
	server: McpServerConfig,
	vars: { PINE_WORKSPACE: string; PINE_HOME: string; PLUGIN_ROOT: string; PLUGIN_DATA: string },
	strict: boolean,
	onUse?: (kind: "root" | "data") => void,
): McpServerConfig {
	const expandAllStr = (s: string): string => {
		if (s.includes("${PLUGIN_ROOT}")) onUse?.("root");
		if (s.includes("${PLUGIN_DATA}")) onUse?.("data");
		return resolvePathPlaceholders(s, vars);
	};
	if (!strict) {
		return mapStrings(server, expandAllStr) as McpServerConfig;
	}
	const pineOnlyVars = { PINE_WORKSPACE: vars.PINE_WORKSPACE, PINE_HOME: vars.PINE_HOME };
	const expandPineOnly = (v: unknown): unknown => mapStrings(v, (s) => resolvePathPlaceholders(s, pineOnlyVars));
	const out: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(server)) {
		if (key === "args" && Array.isArray(val)) {
			out[key] = val.map((item) => (typeof item === "string" ? expandAllStr(item) : item));
		} else if (key === "env" && isPlainObject(val)) {
			out[key] = Object.fromEntries(Object.entries(val).map(([ek, ev]) => [ek, typeof ev === "string" ? expandAllStr(ev) : ev]));
		} else if (key === "cwd" && typeof val === "string") {
			out[key] = expandAllStr(val);
		} else {
			out[key] = expandPineOnly(val);
		}
	}
	return out as McpServerConfig;
}

interface ValidateMcpOptions {
	allowFlatServers: boolean;
	strictSchema: boolean;
	fileRel: string;
	pluginSchema?: string;
}

function validateMcpJson(raw: unknown, options: ValidateMcpOptions): { mcp: McpJsonFile; warnings: string[] } {
	const { allowFlatServers, strictSchema, fileRel, pluginSchema } = options;
	const strictMcp = strictSchema && !allowFlatServers;
	if (!isPlainObject(raw)) throw new Error(`${fileRel} must be a JSON object`);

	// Agent Plugins 1.0/1.1 versioning: when strict root mcp.json declares $schema, require a supported
	// MCP schema matching plugin.json's major.minor version (tolerate absent $schema for legacy exports).
	if (strictMcp && raw.$schema !== undefined) {
		if (!isAgentPluginMcpSchema(raw.$schema)) {
			throw new Error(
				`${fileRel}: unsupported $schema "${String(raw.$schema)}" (expected ${[...AGENT_PLUGIN_MCP_SCHEMAS].map((s) => `"${s}"`).join(" or ")})`,
			);
		}
		const mcpVer = agentPluginSchemaMajorMinor(raw.$schema);
		const pluginVer = agentPluginSchemaMajorMinor(pluginSchema);
		if (mcpVer && pluginVer && mcpVer !== pluginVer) {
			throw new Error(`${fileRel}: $schema version (${mcpVer}) does not match plugin.json $schema version (${pluginVer})`);
		}
	}

	let servers = raw.mcpServers;
	if (servers === undefined && allowFlatServers) {
		const flat: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(raw)) {
			if (isPlainObject(v) && (v.command || v.url || v.pine)) flat[k] = v;
		}
		if (Object.keys(flat).length > 0) servers = flat;
	}
	if (servers === undefined) return { mcp: { ...raw, mcpServers: {} }, warnings: [] };
	if (!isPlainObject(servers)) throw new Error(`${fileRel}: mcpServers must be an object`);

	const normalized: Record<string, McpServerConfig> = {};
	const warnings: string[] = [];
	const skip = (name: string, reason: string) => {
		warnings.push(`${fileRel}: skipped invalid server "${name}": ${reason}`);
	};

	for (const [name, entry] of Object.entries(servers)) {
		if (!isPlainObject(entry)) {
			skip(name, "must be an object");
			continue;
		}

		// Security guards are always fatal (never isolated into a warning):
		// 1. Path confinement on cwd and ${PLUGIN_ROOT}/${PLUGIN_DATA} references.
		if (typeof entry.cwd === "string" && !entry.cwd.startsWith("${")) {
			assertRelativePath(entry.cwd, `${fileRel}: mcpServers.${name}.cwd`);
		}
		assertNoPluginRootEscape(entry, `${fileRel}: mcpServers.${name}`);

		// 2. HTTPS (or localhost HTTP) transport requirement on remote URLs.
		let urlSyntaxInvalid = false;
		if (typeof entry.url === "string" && entry.url.trim()) {
			let parsed: URL | undefined;
			try {
				parsed = new URL(entry.url);
			} catch {
				urlSyntaxInvalid = true;
			}
			if (parsed && parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname))) {
				throw new Error(`${fileRel}: mcpServers.${name}.url must use https (or localhost http)`);
			}
		}

		// Per-server schema/config defects are isolated so valid sibling servers still load (§7.2).
		const emptyCommand = entry.command === undefined || (typeof entry.command === "string" && !entry.command.trim());
		const emptyUrl = entry.url === undefined || (typeof entry.url === "string" && !entry.url.trim());
		if (emptyCommand && emptyUrl && !entry.pine) {
			// Third-party `.mcp.json` files (e.g. Anthropic knowledge-work-plugins) frequently list
			// unconfigured placeholder connectors (`{ "type": "http", "url": "" }`) alongside active ones.
			if (!allowFlatServers) skip(name, 'needs "command", "url", or "pine"');
			continue;
		}
		if (entry.command !== undefined && (typeof entry.command !== "string" || !entry.command.trim())) {
			skip(name, "command must be a non-empty string");
			continue;
		}
		if (entry.url !== undefined && typeof entry.url !== "string") {
			skip(name, "url must be a string");
			continue;
		}
		if (urlSyntaxInvalid) {
			skip(name, "url is not a valid URL");
			continue;
		}
		let serverName = name;
		if (allowFlatServers && !MCP_NAME_RE.test(serverName)) {
			const slug = serverName
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9._-]+/g, "-")
				.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
			if (slug && MCP_NAME_RE.test(slug) && !Object.hasOwn(Object.prototype, slug) && !Object.hasOwn(normalized, slug)) {
				serverName = slug;
			}
		}
		if (!MCP_NAME_RE.test(serverName) || Object.hasOwn(Object.prototype, serverName)) {
			skip(name, `invalid MCP server name "${name}"`);
			continue;
		}
		if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((a) => typeof a !== "string"))) {
			skip(serverName, "args must be an array of strings");
			continue;
		}
		if (entry.env !== undefined && (!isPlainObject(entry.env) || Object.values(entry.env).some((v) => typeof v !== "string"))) {
			skip(serverName, "env must be an object of strings");
			continue;
		}
		if (entry.headers !== undefined && (!isPlainObject(entry.headers) || Object.values(entry.headers).some((v) => typeof v !== "string"))) {
			skip(serverName, "headers must be an object of strings");
			continue;
		}
		if (entry.cwd !== undefined && typeof entry.cwd !== "string") {
			skip(serverName, "cwd must be a string");
			continue;
		}
		if (entry.extensions !== undefined) {
			if (!isPlainObject(entry.extensions) || Object.values(entry.extensions).some((v) => !isPlainObject(v))) {
				skip(serverName, "extensions and each namespace value must be objects");
				continue;
			}
		}
		if (strictMcp) {
			if (isPlainObject(entry.env) && (Object.hasOwn(entry.env, "PLUGIN_ROOT") || Object.hasOwn(entry.env, "PLUGIN_DATA"))) {
				skip(serverName, "env cannot set reserved PLUGIN_ROOT or PLUGIN_DATA");
				continue;
			}
			const disallowedPlaceholderField = Object.entries(entry).find(
				([k, v]) => k !== "args" && k !== "env" && k !== "cwd" && containsPluginPlaceholder(v),
			);
			if (disallowedPlaceholderField) {
				skip(serverName, `\${PLUGIN_ROOT}/\${PLUGIN_DATA} placeholders are only allowed in args, env, and cwd (found in "${disallowedPlaceholderField[0]}")`);
				continue;
			}
		}
		normalized[serverName] = entry as McpServerConfig;
	}
	return { mcp: { ...raw, mcpServers: normalized }, warnings };
}

function hasManifestField(val: unknown): boolean {
	if (typeof val === "string") return val.trim().length > 0;
	if (Array.isArray(val)) return val.length > 0;
	if (isPlainObject(val)) return Object.keys(val).length > 0;
	return Boolean(val);
}

/** Detect Claude/Codex/Agent-Plugins components that Pine does not execute (`hooks`, `commands`, `agents`, `LSP servers`). */
function detectIgnoredComponents(bundleRoot: string, manifest: AgentPluginManifest): string[] {
	const hasFile = (rel: string): boolean => {
		const p = resolveConfined(bundleRoot, rel, rel);
		return fs.existsSync(p) && fs.statSync(p).isFile();
	};
	const hasNonEmptyDir = (rel: string): boolean => {
		const p = resolveConfined(bundleRoot, rel, rel);
		return fs.existsSync(p) && fs.statSync(p).isDirectory() && fs.readdirSync(p).length > 0;
	};
	const ignored: string[] = [];
	if (hasFile("hooks.json") || hasNonEmptyDir("hooks") || hasManifestField(manifest.hooks)) {
		ignored.push("hooks");
	}
	if (hasNonEmptyDir("commands") || hasManifestField(manifest.commands)) {
		ignored.push("commands");
	}
	if (hasNonEmptyDir("agents") || hasManifestField(manifest.agents)) {
		ignored.push("agents");
	}
	if (hasFile(".lsp.json") || hasManifestField(manifest.lspServers)) {
		ignored.push("LSP servers");
	}
	return ignored;
}

const PLUGIN_MANIFEST_PATHS = [
	{ rel: "plugin.json", strictSchema: true },
	{ rel: ".claude-plugin/plugin.json", strictSchema: false },
	{ rel: ".codex-plugin/plugin.json", strictSchema: false },
] as const;

const MCP_JSON_PATHS = [
	{ rel: "mcp.json", allowFlat: false },
	{ rel: ".mcp.json", allowFlat: true },
] as const;

/**
 * Validate an Agent Plugins 1.0.0/1.1.0 (or Claude/Codex plugin) bundle directory locally (zero network fetch).
 * Enforces `$schema` on root `plugin.json`, `name`, optional semver `version`, optional `description`, non-fatal unknown top-level fields (§5.2),
 * strict path and symlink confinement inside `pluginRoot` (§4.1), optional `mcp.json` / `.mcp.json` (§7.2),
 * `skills/<name>/SKILL.md` (§7.1), and optional `dev.pmndre.pine` extension (§8).
 */
export function validateAgentBundle(bundleRoot: string, options: ValidateAgentBundleOptions = {}): ValidatedAgentBundle {
	if (!fs.existsSync(bundleRoot) || !fs.statSync(bundleRoot).isDirectory()) {
		throw new Error(`bundle directory not found: ${bundleRoot}`);
	}
	assertNoEscapingSymlinks(bundleRoot);

	let foundManifest: { rel: string; path: string; strictSchema: boolean } | undefined;
	for (const candidate of PLUGIN_MANIFEST_PATHS) {
		const p = resolveConfined(bundleRoot, candidate.rel, candidate.rel);
		if (fs.existsSync(p) && fs.statSync(p).isFile()) {
			foundManifest = { rel: candidate.rel, path: p, strictSchema: candidate.strictSchema };
			break;
		}
	}

	let manifest: AgentPluginManifest;
	if (foundManifest) {
		let rawManifest: unknown;
		try {
			rawManifest = JSON.parse(fs.readFileSync(foundManifest.path, "utf8"));
		} catch (e) {
			throw new Error(`invalid ${foundManifest.rel}: ${errText(e)}`);
		}
		if (!isPlainObject(rawManifest)) throw new Error(`${foundManifest.rel} must be a JSON object`);

		if (foundManifest.strictSchema) {
			if (!isAgentPluginSchema(rawManifest.$schema)) {
				throw new Error(`plugin.json: unsupported or missing $schema (expected ${[...AGENT_PLUGIN_SCHEMAS].map((s) => `"${s}"`).join(" or ")})`);
			}
		} else if (
			typeof rawManifest.$schema === "string" &&
			rawManifest.$schema.startsWith("https://agent-plugins.org/") &&
			!isAgentPluginSchema(rawManifest.$schema)
		) {
			throw new Error(`${foundManifest.rel}: unsupported $schema "${rawManifest.$schema}"`);
		}
		if (typeof rawManifest.name !== "string" || !NAME_RE.test(rawManifest.name)) {
			throw new Error(`${foundManifest.rel}: invalid "name" (expected kebab-case identifier matching ${NAME_RE})`);
		}
		if (rawManifest.version !== undefined) {
			if (foundManifest.strictSchema) {
				if (typeof rawManifest.version !== "string" || !SEMVER_RE.test(rawManifest.version)) {
					throw new Error('plugin.json: invalid "version" (expected semver string, e.g. "1.0.0")');
				}
			} else if (typeof rawManifest.version !== "string" || !rawManifest.version.trim() || rawManifest.version.length > 64 || /[\u0000-\u001f]/.test(rawManifest.version)) {
				throw new Error(`${foundManifest.rel}: invalid "version"`);
			}
		}
		if (rawManifest.description !== undefined && typeof rawManifest.description !== "string") {
			throw new Error(`${foundManifest.rel}: "description" must be a string`);
		}
		if (rawManifest.extensions !== undefined) {
			if (!isPlainObject(rawManifest.extensions)) {
				throw new Error(`${foundManifest.rel}: "extensions" must be an object`);
			}
			for (const [ns, val] of Object.entries(rawManifest.extensions)) {
				if (!isPlainObject(val)) {
					throw new Error(`${foundManifest.rel}: extensions["${ns}"] must be an object`);
				}
			}
		}
		manifest = {
			...rawManifest,
			$schema: typeof rawManifest.$schema === "string" && rawManifest.$schema.trim() ? rawManifest.$schema : AGENT_PLUGIN_SCHEMA,
			name: rawManifest.name,
		} as AgentPluginManifest;
	} else if (options.fallbackManifest) {
		const fb = options.fallbackManifest;
		if (!NAME_RE.test(fb.name)) {
			throw new Error(`fallback manifest: invalid "name" (expected kebab-case identifier matching ${NAME_RE})`);
		}
		manifest = {
			$schema: AGENT_PLUGIN_SCHEMA,
			name: fb.name,
			...(fb.version ? { version: fb.version } : {}),
			...(fb.description ? { description: fb.description } : {}),
		};
	} else {
		throw new Error(`missing plugin.json in ${bundleRoot}`);
	}

	// Optional Pine extension (§8).
	let pineExtension: PineBundleExtension | undefined;
	const rawExt = manifest.extensions?.[PINE_EXTENSION_KEY];
	if (rawExt !== undefined) {
		if (!isPlainObject(rawExt)) throw new Error(`plugin.json: extensions["${PINE_EXTENSION_KEY}"] must be an object`);
		if (rawExt.template !== undefined) {
			if (typeof rawExt.template !== "string") throw new Error(`plugin.json: extensions["${PINE_EXTENSION_KEY}"].template must be a relative path`);
			resolveConfined(bundleRoot, rawExt.template, "extensions.template");
		}
		if (rawExt.workspaceFiles !== undefined) {
			if (!Array.isArray(rawExt.workspaceFiles) || rawExt.workspaceFiles.some((f) => typeof f !== "string")) {
				throw new Error(`plugin.json: extensions["${PINE_EXTENSION_KEY}"].workspaceFiles must be an array of paths`);
			}
			for (const f of rawExt.workspaceFiles) resolveConfined(bundleRoot, f, "extensions.workspaceFiles");
		}
		if (rawExt.includedFiles !== undefined) {
			if (!Array.isArray(rawExt.includedFiles) || rawExt.includedFiles.some((f) => typeof f !== "string")) {
				throw new Error(`plugin.json: extensions["${PINE_EXTENSION_KEY}"].includedFiles must be an array of paths`);
			}
			for (const f of rawExt.includedFiles) resolveConfined(bundleRoot, f, "extensions.includedFiles");
		}
		pineExtension = rawExt as PineBundleExtension;
	}

	// Optional agent-template.json.
	let template: PineAgentTemplate | undefined;
	const templateRel = pineExtension?.template ?? PINE_TEMPLATE_REL;
	const templatePath = resolveConfined(bundleRoot, templateRel, "agent-template.json");
	if (fs.existsSync(templatePath)) {
		let rawTpl: unknown;
		try {
			rawTpl = JSON.parse(fs.readFileSync(templatePath, "utf8"));
		} catch (e) {
			throw new Error(`invalid ${templateRel}: ${errText(e)}`);
		}
		if (!isPlainObject(rawTpl)) throw new Error(`${templateRel} must be a JSON object`);
		template = {
			tools: Array.isArray(rawTpl.tools) ? rawTpl.tools.map(String) : undefined,
			color: typeof rawTpl.color === "string" ? rawTpl.color : undefined,
			notify: typeof rawTpl.notify === "boolean" ? rawTpl.notify : undefined,
			model: typeof rawTpl.model === "string" ? rawTpl.model : undefined,
			thinking: typeof rawTpl.thinking === "string" ? rawTpl.thinking : undefined,
			mode: typeof rawTpl.mode === "string" ? rawTpl.mode : undefined,
			sources: Array.isArray(rawTpl.sources) ? (rawTpl.sources.filter(isPlainObject) as Array<Record<string, unknown>>) : [],
			routes: Array.isArray(rawTpl.routes) ? (rawTpl.routes.filter(isPlainObject) as Array<Record<string, unknown>>) : [],
			schedules: Array.isArray(rawTpl.schedules) ? (rawTpl.schedules.filter(isPlainObject) as Array<Record<string, unknown>>) : [],
			requiredEnv: Array.isArray(rawTpl.requiredEnv) ? rawTpl.requiredEnv.map(String) : [],
		};
	}

	// Optional mcp.json / .mcp.json (§7.2).
	let mcp: McpJsonFile | undefined;
	let mcpStrict = false;
	const warnings: string[] = [];
	for (const candidate of MCP_JSON_PATHS) {
		const mcpPath = resolveConfined(bundleRoot, candidate.rel, candidate.rel);
		if (fs.existsSync(mcpPath) && fs.statSync(mcpPath).isFile()) {
			let rawMcp: unknown;
			try {
				rawMcp = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
			} catch (e) {
				throw new Error(`invalid ${candidate.rel}: ${errText(e)}`);
			}
			const strictSchema = foundManifest?.strictSchema === true;
			const validatedMcp = validateMcpJson(rawMcp, {
				allowFlatServers: candidate.allowFlat,
				strictSchema,
				fileRel: candidate.rel,
				pluginSchema: manifest.$schema,
			});
			mcp = validatedMcp.mcp;
			mcpStrict = strictSchema && !candidate.allowFlat;
			warnings.push(...validatedMcp.warnings);
			break;
		}
	}

	// Standard skills/<name>/SKILL.md (§7.1) or explicit marketplace skillDirs.
	const skills: Array<{ name: string; dir: string }> = [];
	const rootReal = realish(bundleRoot);
	const seenSkillDirs = new Set<string>();
	const addSkillsFromRoot = (dir: string) => {
		if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
		const loaded = loadSkillsFromDir({ dir, source: "package" }).skills;
		for (const sk of loaded) {
			const dirReal = realish(sk.baseDir);
			const fileReal = realish(sk.filePath);
			if (!isInside(rootReal, dirReal) || !isInside(rootReal, fileReal)) {
				throw new Error(`skill "${sk.name}" escapes plugin root`);
			}
			if (seenSkillDirs.has(dirReal)) continue;
			seenSkillDirs.add(dirReal);
			skills.push({ name: sk.name, dir: dirReal });
		}
	};

	const manifestSkillDirs: string[] = [];
	if (typeof manifest.skills === "string" && manifest.skills.trim()) {
		manifestSkillDirs.push(manifest.skills.trim());
	} else if (Array.isArray(manifest.skills)) {
		for (const item of manifest.skills) {
			if (typeof item === "string" && item.trim()) manifestSkillDirs.push(item.trim());
		}
	}

	const explicitSkillDirs = options.skillDirs && options.skillDirs.length > 0 ? options.skillDirs : manifestSkillDirs;
	if (explicitSkillDirs.length > 0) {
		for (const rel of explicitSkillDirs) {
			const trimmed = rel.trim();
			const skillDir =
				trimmed === "." || trimmed === "./"
					? bundleRoot
					: resolveConfined(bundleRoot, trimmed, `skills[${rel}]`);
			if (!isInside(rootReal, realish(skillDir))) {
				throw new Error(`skill "${rel}" escapes plugin root`);
			}
			addSkillsFromRoot(skillDir);
		}
	} else {
		const skillsRoot = resolveConfined(bundleRoot, "skills", "skills");
		addSkillsFromRoot(skillsRoot);
	}

	const lockedSkills = parseSkillsLock(bundleRoot);

	const ignoredComponents = detectIgnoredComponents(bundleRoot, manifest);
	const hasInstallable =
		skills.length > 0 || lockedSkills.length > 0 || Object.keys(mcp?.mcpServers ?? {}).length > 0 || pineExtension !== undefined || template !== undefined;
	if (ignoredComponents.length > 0) {
		if (!hasInstallable) {
			warnings.push(`No installable skills or MCP servers found in Pine; unsupported components ignored: ${ignoredComponents.join(", ")}.`);
		} else {
			warnings.push(`Unsupported components ignored: ${ignoredComponents.join(", ")}.`);
		}
	} else if (!hasInstallable) {
		warnings.push("No installable skills, MCP servers, or Pine agent configuration found in this bundle.");
	}

	return { root: rootReal, manifest, pineExtension, template, mcp, mcpStrict, skills, lockedSkills, ignoredComponents, warnings };
}

function toLockedSkillSummary(entry: LockedSkillEntry): LockedSkillSummary {
	return {
		name: entry.name,
		source: entry.source,
		sourceType: entry.sourceType,
		...(entry.skillPath ? { skillPath: entry.skillPath } : {}),
		...(entry.ref ? { ref: entry.ref } : {}),
		...(entry.commit ? { commit: entry.commit } : {}),
	};
}

/**
 * Parse and validate an optional `skills-lock.json` (v1/v2 `npx skills` lockfile) at a bundle root.
 * Security boundary: only public HTTPS remote git repositories (`github`, `gitlab`, or public `https://`)
 * are permitted; local paths, `file://`, `http://`, `ssh://`, private/loopback/metadata hosts, and
 * path traversals in `skillPath` are strictly rejected.
 */
export function parseSkillsLock(bundleRoot: string): LockedSkillEntry[] {
	const lockPath = resolveConfined(bundleRoot, SKILLS_LOCK_FILE, SKILLS_LOCK_FILE);
	if (!fs.existsSync(lockPath)) return [];
	if (!fs.statSync(lockPath).isFile()) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: expected a regular file`);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
	} catch (e) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: ${errText(e)}`);
	}
	if (!isPlainObject(raw)) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: expected a JSON object`);
	}
	if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: "version" must be a positive integer`);
	}
	if (!isPlainObject(raw.skills)) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: "skills" must be an object`);
	}
	const skillEntries = Object.entries(raw.skills);
	if (skillEntries.length > MAX_LOCKED_SKILLS) {
		throw new Error(`invalid ${SKILLS_LOCK_FILE}: too many locked skills (${skillEntries.length} > ${MAX_LOCKED_SKILLS})`);
	}

	const out: LockedSkillEntry[] = [];
	for (const [slug, item] of skillEntries) {
		if (!NAME_RE.test(slug)) {
			throw new Error(`invalid ${SKILLS_LOCK_FILE}: invalid skill name "${slug}"`);
		}
		assertRelativePath(slug, `${SKILLS_LOCK_FILE}.skills`);
		if (!isPlainObject(item)) {
			throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug} must be an object`);
		}
		if (typeof item.source !== "string" || !item.source.trim()) {
			throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source must be a non-empty string`);
		}
		const source = item.source.trim();
		if (source.startsWith("-") || /[\s\u0000-\u001f]/.test(source) || source.startsWith("ext::") || source.startsWith("fd::")) {
			throw new Error(`invalid ${SKILLS_LOCK_FILE}: unsafe source "${source}" for skill "${slug}"`);
		}

		const rawType = typeof item.sourceType === "string" && item.sourceType.trim() ? item.sourceType.trim().toLowerCase() : undefined;
		let sourceType: LockedSkillSourceType;
		let cloneUrl: string;
		if (rawType === "github" || (!rawType && GITHUB_REPO_RE.test(source))) {
			if (!GITHUB_REPO_RE.test(source) || source.split("/").some((seg) => seg === "." || seg === "..")) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source "${source}" must be "owner/repo" for github`);
			}
			sourceType = "github";
			cloneUrl = `https://github.com/${source}.git`;
		} else if (rawType === "gitlab") {
			if (!GITLAB_REPO_RE.test(source) || source.split("/").some((seg) => seg === "." || seg === "..")) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source "${source}" must be "group/repo" for gitlab`);
			}
			sourceType = "gitlab";
			cloneUrl = `https://gitlab.com/${source}.git`;
		} else if (rawType === "git" || (!rawType && source.startsWith("https://"))) {
			const parsedUrl = URL.parse(source);
			if (!parsedUrl || parsedUrl.protocol !== "https:" || !parsedUrl.hostname) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source must be a public https:// git URL`);
			}
			if (parsedUrl.username || parsedUrl.password) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source cannot contain embedded credentials`);
			}
			if (localTarget(parsedUrl.href)) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.source cannot target loopback, local, or private addresses`);
			}
			sourceType = "git";
			cloneUrl = parsedUrl.href;
		} else {
			throw new Error(`invalid ${SKILLS_LOCK_FILE}: unsupported sourceType "${rawType ?? "unknown"}" or source "${source}" for skill "${slug}" (use github, gitlab, or public https:// URL)`);
		}

		let skillPath: string | undefined;
		if (item.skillPath !== undefined) {
			if (typeof item.skillPath !== "string" || !item.skillPath.trim()) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.skillPath must be a non-empty relative path`);
			}
			skillPath = assertRelativePath(item.skillPath.trim(), `${SKILLS_LOCK_FILE}.skills.${slug}.skillPath`);
		}

		let ref: string | undefined;
		if (item.ref !== undefined) {
			if (typeof item.ref !== "string" || !item.ref.trim()) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.ref must be a non-empty string`);
			}
			ref = item.ref.trim();
			if (ref.startsWith("-") || /[\s\u0000-\u001f]/.test(ref)) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: unsafe ref "${ref}" for skill "${slug}"`);
			}
		}

		let commit: string | undefined;
		if (item.commit !== undefined) {
			if (typeof item.commit !== "string" || !COMMIT_SHA_RE.test(item.commit.trim())) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.commit must be a 40-char git SHA`);
			}
			commit = item.commit.trim().toLowerCase();
		}

		let computedHash: string | undefined;
		if (item.computedHash !== undefined) {
			if (typeof item.computedHash !== "string" || !item.computedHash.trim() || /[\s\u0000-\u001f]/.test(item.computedHash.trim())) {
				throw new Error(`invalid ${SKILLS_LOCK_FILE}: skills.${slug}.computedHash must be a non-empty token`);
			}
			computedHash = item.computedHash.trim();
		}

		out.push({
			name: slug,
			source,
			sourceType,
			cloneUrl,
			...(skillPath ? { skillPath } : {}),
			...(ref ? { ref } : {}),
			...(commit ? { commit } : {}),
			...(computedHash ? { computedHash } : {}),
		});
	}

	return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readRawJson(file: string): Record<string, unknown> {
	if (!fs.existsSync(file)) return {};
	const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	return isPlainObject(parsed) ? parsed : {};
}

function copyTreeChecked(srcDir: string, dstDir: string, rootReal: string, includeMemory: boolean, onFile: (src: string, dst: string, rel: string) => void, relPrefix = ""): void {
	fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
		assertNotForbiddenPath(rel, includeMemory, "export");
		const src = path.join(srcDir, entry.name);
		const dst = path.join(dstDir, entry.name);
		const st = fs.lstatSync(src);
		if (st.isSymbolicLink()) throw new Error(`refused export: "${rel}" is a symlink`);
		if (!isInside(rootReal, realish(src))) throw new Error(`refused export: "${rel}" escapes root`);
		if (st.isDirectory()) {
			copyTreeChecked(src, dst, rootReal, includeMemory, onFile, rel);
		} else if (st.isFile()) {
			onFile(src, dst, rel);
		}
	}
}

function writeCheckedFile(src: string, dst: string, label: string, cfg: PineConfig, agent: AgentConfig, envSecrets: Map<string, string>, normalize: boolean): void {
	const buf = fs.readFileSync(src);
	fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
	if (isBinaryBuffer(buf)) {
		scanTextForSecrets(buf.toString("latin1"), label, envSecrets);
		fs.writeFileSync(dst, buf, { mode: 0o600 });
		return;
	}
	const raw = buf.toString("utf8");
	const text = normalize ? normalizeExportText(raw, cfg, agent) : raw;
	scanTextForSecrets(text, label, envSecrets);
	fs.writeFileSync(dst, text, { mode: 0o600 });
}

function checkSensitiveObjectEntries(obj: Record<string, unknown>, label: string): void {
	for (const [k, v] of Object.entries(obj)) {
		if (typeof v === "string" && v.trim() && SENSITIVE_KEY_RE.test(k) && !v.includes("${")) {
			throw new Error(`refused export: ${label}.${k} has a literal secret value; reference an environment variable like \${${k.toUpperCase()}} instead`);
		}
	}
}

export function copyDirRecursive(from: string, to: string): void {
	fs.mkdirSync(to, { recursive: true, mode: 0o700 });
	for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
		const src = path.join(from, entry.name);
		const dst = path.join(to, entry.name);
		if (entry.isDirectory()) copyDirRecursive(src, dst);
		else if (entry.isFile()) fs.copyFileSync(src, dst);
	}
}

const MAX_ZIP_EXPORT_BYTES = 50 * 1024 * 1024;

async function collectAgentSkillSources(cfg: PineConfig, agent: AgentConfig): Promise<Map<string, { dir: string; root: string }>> {
	const skillSources = new Map<string, { dir: string; root: string }>();
	const collectSkillsFrom = (dir: string, root: string) => {
		if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
		const rootReal = realish(root);
		for (const sk of loadSkillsFromDir({ dir, source: "agent" }).skills) {
			const baseReal = realish(sk.baseDir);
			const fileReal = realish(sk.filePath);
			if (!isInside(rootReal, baseReal) || !isInside(rootReal, fileReal)) continue;
			const slug = path.basename(baseReal);
			if (!NAME_RE.test(slug) || skillSources.has(slug)) continue;
			skillSources.set(slug, { dir: baseReal, root: baseReal });
		}
	};
	collectSkillsFrom(agentSkillsDir(agent), agentSkillsDir(agent));
	for (const folder of agent.skills) collectSkillsFrom(folder, folder);
	for (const ext of await listExtensions(cfg, agent)) {
		if (ext.scope !== "agent" || ext.problem) continue;
		for (const skillDir of ext.load.skills) collectSkillsFrom(skillDir, skillDir);
	}
	return skillSources;
}

/**
 * Inspect an agent's exportable workspace files, skills, MCP servers, automations, defaults,
 * and per-item required env var names (never exposing secret values or reading `.env`).
 */
export async function inspectAgentExport(cfg: PineConfig, agentId: string): Promise<AgentExportInventory> {
	if (!Object.hasOwn(cfg.agents, agentId)) {
		throw new Error(`unknown agent "${agentId}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
	}
	const agent = cfg.agents[agentId];
	const rawAgent = readRawJson(path.join(agent.dir, "agent.json"));
	const rawPine = readRawJson(path.join(cfg.home, "pine.json"));
	const workspaceReal = realish(agent.workspace);

	const workspaceFiles: ExportWorkspaceFileInfo[] = (["AGENTS.md", "SOUL.md", "TOOLS.md", "MEMORY.md"] as const).map((name) => {
		const required = name === "AGENTS.md";
		const src = path.join(agent.workspace, name);
		let exists = false;
		let bytes = 0;
		if (fs.existsSync(src)) {
			const st = fs.lstatSync(src);
			if (!st.isSymbolicLink() && st.isFile() && isInside(workspaceReal, realish(src))) {
				const raw = fs.readFileSync(src, "utf8");
				const hasContent = required || ownText(raw).trim().length > 0;
				if (hasContent) {
					exists = true;
					bytes = st.size;
				}
			}
		}
		if (required && !exists) {
			const fallback = instructionsWith(agentId, purposeOf(agent) || agent.description || `Agent ${agentId}`, "");
			exists = true;
			bytes = Buffer.byteLength(fallback, "utf8");
		}
		return {
			name,
			exists,
			bytes,
			required,
			defaultIncluded: required || (name !== "MEMORY.md" && exists),
		};
	});

	const skillSources = await collectAgentSkillSources(cfg, agent);
	const skills = [...skillSources.keys()].sort();

	const mcpServers: ExportMcpItem[] = [];
	const rawMcp = isPlainObject(rawAgent.mcp) ? rawAgent.mcp : {};
	for (const [name, rawEntry] of Object.entries(rawMcp)) {
		if (!isPlainObject(rawEntry) || rawEntry.session !== undefined) continue;
		const envSet = new Set<string>();
		collectEnvRefs(rawEntry, envSet);
		mcpServers.push({ name, requiredEnv: [...envSet].sort() });
	}
	mcpServers.sort((a, b) => a.name.localeCompare(b.name));

	const automations: ExportAutomationItem[] = [];
	const rawSources = isPlainObject(rawAgent.sources) ? rawAgent.sources : {};
	let sourceIdx = 0;
	for (const [name, rawSrc] of Object.entries(rawSources)) {
		if (!isPlainObject(rawSrc) || rawSrc.session !== undefined) continue;
		const envSet = new Set<string>();
		collectEnvRefs({ name, ...rawSrc }, envSet);
		automations.push({ kind: "source", name: name || `source${sourceIdx}`, requiredEnv: [...envSet].sort() });
		sourceIdx++;
	}

	const rawRoutes = Array.isArray(rawPine.routes) ? rawPine.routes : [];
	let routeIdx = 0;
	for (const rawRoute of rawRoutes) {
		if (!isPlainObject(rawRoute)) continue;
		if (rawRoute.of !== agentId && rawRoute.agent !== agentId) continue;
		const envSet = new Set<string>();
		collectEnvRefs(rawRoute, envSet);
		const name = typeof rawRoute.name === "string" && rawRoute.name ? rawRoute.name : `route${routeIdx}`;
		automations.push({ kind: "route", name, requiredEnv: [...envSet].sort() });
		routeIdx++;
	}

	const rawSchedules = Array.isArray(rawAgent.schedules) ? rawAgent.schedules : [];
	let schedIdx = 0;
	for (const rawSched of rawSchedules) {
		if (!isPlainObject(rawSched) || rawSched.session !== undefined) continue;
		const envSet = new Set<string>();
		collectEnvRefs(rawSched, envSet);
		const name = typeof rawSched.name === "string" && rawSched.name ? rawSched.name : `schedule${schedIdx}`;
		automations.push({ kind: "schedule", name, requiredEnv: [...envSet].sort() });
		schedIdx++;
	}

	const disabledFile = path.join(agent.dir, DISABLED_IMPORTS_FILE);
	if (fs.existsSync(disabledFile)) {
		const prev = readRawJson(disabledFile);
		if (Array.isArray(prev.routes)) {
			for (const r of prev.routes) {
				if (!isPlainObject(r)) continue;
				const envSet = new Set<string>();
				collectEnvRefs(r, envSet);
				const name = typeof r.name === "string" && r.name ? r.name : `route${routeIdx}`;
				automations.push({ kind: "route", name, requiredEnv: [...envSet].sort() });
				routeIdx++;
			}
		}
		if (Array.isArray(prev.schedules)) {
			for (const s of prev.schedules) {
				if (!isPlainObject(s)) continue;
				const envSet = new Set<string>();
				collectEnvRefs(s, envSet);
				const name = typeof s.name === "string" && s.name ? s.name : `schedule${schedIdx}`;
				automations.push({ kind: "schedule", name, requiredEnv: [...envSet].sort() });
				schedIdx++;
			}
		}
	}

	const bundleName = agentId.toLowerCase().replace(/_/g, "-");
	const description = purposeOf(agent) || agent.description || undefined;
	const toolList = Array.isArray(rawAgent.tools) ? rawAgent.tools.map(String) : (agent.tools ?? [...AGENT_TOOLS]);
	return {
		agentId,
		filename: `${bundleName}.pine-agent.zip`,
		...(description ? { description } : {}),
		workspaceFiles,
		skills,
		mcpServers,
		automations,
		defaults: {
			...(typeof rawAgent.model === "string" ? { model: rawAgent.model } : agent.model ? { model: agent.model } : {}),
			mode: typeof rawAgent.mode === "string" ? rawAgent.mode : agent.mode,
			thinking: typeof rawAgent.thinking === "string" ? rawAgent.thinking : agent.thinking,
			toolCount: toolList.length,
		},
	};
}

/**
 * Build and validate a secret-free Agent Plugins 1.1.0 bundle inside a temporary staging directory.
 * Callers must remove `stageDir` in a `finally` block.
 */
async function stageAgentBundle(
	cfg: PineConfig,
	agentId: string,
	options: ExportAgentOptions = {},
): Promise<{ stageDir: string; result: Omit<ExportAgentResult, "outDir"> }> {
	if (!Object.hasOwn(cfg.agents, agentId)) {
		throw new Error(`unknown agent "${agentId}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
	}
	const agent = cfg.agents[agentId];
	const version = options.version ?? "1.0.0";
	if (!SEMVER_RE.test(version)) throw new Error(`invalid bundle version "${version}" (expected semver like "1.0.0")`);
	const includeSoul = options.includeSoul !== false;
	const includeTools = options.includeTools !== false;
	const includeMemory = options.includeMemory === true;
	const includeAutomations = options.includeAutomations !== false;
	const includeDefaults = options.includeDefaults !== false;
	const skillFilter = options.skills ? new Set(options.skills) : undefined;
	const mcpFilter = options.mcpServers ? new Set(options.mcpServers) : undefined;
	const sourceFilter = options.automations?.sources ? new Set(options.automations.sources) : undefined;
	const routeFilter = options.automations?.routes ? new Set(options.automations.routes) : undefined;
	const scheduleFilter = options.automations?.schedules ? new Set(options.automations.schedules) : undefined;
	const envSecrets = collectEnvSecrets(cfg, agent);
	const requiredEnvSet = new Set<string>();

	// Read raw JSON files (uninterpolated) so ${VAR} references are preserved and never expanded into secrets.
	const rawAgent = readRawJson(path.join(agent.dir, "agent.json"));
	const rawPine = readRawJson(path.join(cfg.home, "pine.json"));

	const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-export-"));
	try {
		const pineDir = path.join(stageDir, PINE_EXTENSION_KEY);
		fs.mkdirSync(pineDir, { recursive: true, mode: 0o700 });
		const workspaceReal = realish(agent.workspace);
		const workspaceFiles: string[] = [];

		// 1. Workspace prompt files: AGENTS.md (required), SOUL.md, workspace TOOLS.md, optional MEMORY.md.
		const exportWorkspaceMd = (name: string, required: boolean) => {
			const src = path.join(agent.workspace, name);
			if (!fs.existsSync(src)) {
				if (required) {
					const fallback = instructionsWith(agentId, purposeOf(agent) || agent.description || `Agent ${agentId}`, "");
					const normalized = normalizeExportText(fallback, cfg, agent);
					scanTextForSecrets(normalized, `${PINE_EXTENSION_KEY}/${name}`, envSecrets);
					fs.writeFileSync(path.join(pineDir, name), `${normalized}\n`, { mode: 0o600 });
					workspaceFiles.push(`${PINE_EXTENSION_KEY}/${name}`);
				}
				return;
			}
			const st = fs.lstatSync(src);
			if (st.isSymbolicLink() || !isInside(workspaceReal, realish(src))) {
				throw new Error(`refused export: workspace/${name} is a symlink or outside workspace`);
			}
			const raw = fs.readFileSync(src, "utf8");
			const cleaned = ownText(raw);
			if (!required && !cleaned.trim()) return;
			const content = cleaned.trim() ? raw : instructionsWith(agentId, purposeOf(agent) || agent.description || `Agent ${agentId}`, "");
			const normalized = normalizeExportText(content, cfg, agent);
			scanTextForSecrets(normalized, `${PINE_EXTENSION_KEY}/${name}`, envSecrets);
			fs.writeFileSync(path.join(pineDir, name), normalized, { mode: 0o600 });
			workspaceFiles.push(`${PINE_EXTENSION_KEY}/${name}`);
		};

		exportWorkspaceMd("AGENTS.md", true);
		if (includeSoul) exportWorkspaceMd("SOUL.md", false);
		if (includeTools) exportWorkspaceMd("TOOLS.md", false);
		if (includeMemory) exportWorkspaceMd("MEMORY.md", false);

		// 2. Optional extra workspace files via --include.
		const includedFiles: string[] = [];
		for (const rawRel of options.include ?? []) {
			const cleanRel = assertRelativePath(rawRel, "--include");
			assertNotForbiddenPath(cleanRel, includeMemory, "--include");
			const src = resolveConfined(agent.workspace, cleanRel, "--include");
			if (!fs.existsSync(src)) throw new Error(`--include path not found in workspace: "${cleanRel}"`);
			const st = fs.lstatSync(src);
			if (st.isSymbolicLink()) throw new Error(`refused export: --include "${cleanRel}" is a symlink`);
			const dstBase = path.join(pineDir, "files", cleanRel);
			if (st.isDirectory()) {
				copyTreeChecked(
					src,
					dstBase,
					workspaceReal,
					includeMemory,
					(fileSrc, fileDst, childRel) => {
						const relInBundle = `${PINE_EXTENSION_KEY}/files/${cleanRel}/${childRel}`;
						writeCheckedFile(fileSrc, fileDst, relInBundle, cfg, agent, envSecrets, true);
						includedFiles.push(relInBundle);
					},
				);
			} else if (st.isFile()) {
				const relInBundle = `${PINE_EXTENSION_KEY}/files/${cleanRel}`;
				writeCheckedFile(src, dstBase, relInBundle, cfg, agent, envSecrets, true);
				includedFiles.push(relInBundle);
			}
		}

		// 3. Agent-scoped skills -> skills/<name>/SKILL.md + siblings.
		const skillSources = await collectAgentSkillSources(cfg, agent);

		const exportedSkills: string[] = [];
		for (const [slug, { dir, root }] of skillSources) {
			if (skillFilter && !skillFilter.has(slug)) continue;
			const dstSkillDir = path.join(stageDir, "skills", slug);
			copyTreeChecked(dir, dstSkillDir, root, false, (fileSrc, fileDst, rel) => {
				writeCheckedFile(fileSrc, fileDst, `skills/${slug}/${rel}`, cfg, agent, envSecrets, true);
			});
			exportedSkills.push(slug);
		}
		exportedSkills.sort();

		// 4. Agent-scoped MCP servers -> mcp.json (no session-scoped servers, zero secrets).
		const mcpServers: Record<string, McpServerConfig> = {};
		const rawMcp = isPlainObject(rawAgent.mcp) ? rawAgent.mcp : {};
		for (const [name, rawEntry] of Object.entries(rawMcp)) {
			if (!isPlainObject(rawEntry) || rawEntry.session !== undefined) continue;
			if (mcpFilter && !mcpFilter.has(name)) continue;
			const normalized = mapStrings(
				collectAndNormalizeEnvRefs(rawEntry, requiredEnvSet),
				(s) => normalizeExportText(s, cfg, agent),
			) as Record<string, unknown>;
			if (isPlainObject(normalized.env)) checkSensitiveObjectEntries(normalized.env, `mcp.${name}.env`);
			if (isPlainObject(normalized.headers)) checkSensitiveObjectEntries(normalized.headers, `mcp.${name}.headers`);
			const serialized = JSON.stringify(normalized);
			scanTextForSecrets(serialized, `mcp.json (${name})`, envSecrets);
			delete normalized.session;
			mcpServers[name] = normalized as McpServerConfig;
		}
		const exportedMcpNames = Object.keys(mcpServers).sort();
		if (exportedMcpNames.length > 0) {
			const mcpJsonText = `${JSON.stringify({ $schema: AGENT_PLUGIN_MCP_SCHEMA, mcpServers }, null, 2)}\n`;
			scanTextForSecrets(mcpJsonText, "mcp.json", envSecrets);
			fs.writeFileSync(path.join(stageDir, "mcp.json"), mcpJsonText, { mode: 0o600 });
		}

		// 5. Pine agent-template.json (tools, color, notify, model?, thinking?, mode?, sources, routes, schedules, requiredEnv).
		const exportedSources: Array<Record<string, unknown>> = [];
		const exportedRoutes: Array<Record<string, unknown>> = [];
		const exportedSchedules: Array<Record<string, unknown>> = [];

		if (includeAutomations) {
			const rawSources = isPlainObject(rawAgent.sources) ? rawAgent.sources : {};
			let sourceIdx = 0;
			for (const [name, rawSrc] of Object.entries(rawSources)) {
				if (!isPlainObject(rawSrc) || rawSrc.session !== undefined) continue;
				const itemName = name || `source${sourceIdx}`;
				sourceIdx++;
				if (sourceFilter && !sourceFilter.has(itemName)) continue;
				const normalized = mapStrings(
					collectAndNormalizeEnvRefs({ name, ...rawSrc }, requiredEnvSet),
					(s) => normalizeExportText(s, cfg, agent),
				) as Record<string, unknown>;
				checkSensitiveObjectEntries(normalized, `sources.${name}`);
				delete normalized.session;
				exportedSources.push(normalized);
			}

			const rawRoutes = Array.isArray(rawPine.routes) ? rawPine.routes : [];
			let routeIdx = 0;
			for (const rawRoute of rawRoutes) {
				if (!isPlainObject(rawRoute)) continue;
				if (rawRoute.of !== agentId && rawRoute.agent !== agentId) continue;
				const itemName = typeof rawRoute.name === "string" && rawRoute.name ? rawRoute.name : `route${routeIdx}`;
				routeIdx++;
				if (routeFilter && !routeFilter.has(itemName)) continue;
				const normalized = mapStrings(
					collectAndNormalizeEnvRefs(rawRoute, requiredEnvSet),
					(s) => normalizeExportText(s, cfg, agent),
				) as Record<string, unknown>;
				exportedRoutes.push(normalized);
			}

			const rawSchedules = Array.isArray(rawAgent.schedules) ? rawAgent.schedules : [];
			let schedIdx = 0;
			for (const rawSched of rawSchedules) {
				if (!isPlainObject(rawSched) || rawSched.session !== undefined) continue;
				const itemName = typeof rawSched.name === "string" && rawSched.name ? rawSched.name : `schedule${schedIdx}`;
				schedIdx++;
				if (scheduleFilter && !scheduleFilter.has(itemName)) continue;
				const normalized = mapStrings(
					collectAndNormalizeEnvRefs(rawSched, requiredEnvSet),
					(s) => normalizeExportText(s, cfg, agent),
				) as Record<string, unknown>;
				delete normalized.session;
				exportedSchedules.push(normalized);
			}

			// Also include any previously imported disabled routes/schedules if present.
			const disabledFile = path.join(agent.dir, DISABLED_IMPORTS_FILE);
			if (fs.existsSync(disabledFile)) {
				const prev = readRawJson(disabledFile);
				if (Array.isArray(prev.routes)) {
					for (const r of prev.routes) {
						if (!isPlainObject(r)) continue;
						const itemName = typeof r.name === "string" && r.name ? r.name : `route${routeIdx}`;
						routeIdx++;
						if (routeFilter && !routeFilter.has(itemName)) continue;
						const normalized = mapStrings(collectAndNormalizeEnvRefs(r, requiredEnvSet), (s) => normalizeExportText(s, cfg, agent)) as Record<string, unknown>;
						exportedRoutes.push(normalized);
					}
				}
				if (Array.isArray(prev.schedules)) {
					for (const s of prev.schedules) {
						if (!isPlainObject(s)) continue;
						const itemName = typeof s.name === "string" && s.name ? s.name : `schedule${schedIdx}`;
						schedIdx++;
						if (scheduleFilter && !scheduleFilter.has(itemName)) continue;
						const normalized = mapStrings(collectAndNormalizeEnvRefs(s, requiredEnvSet), (s2) => normalizeExportText(s2, cfg, agent)) as Record<string, unknown>;
						exportedSchedules.push(normalized);
					}
				}
			}
		}

		const automations: DisabledItems = {
			sources: exportedSources.map((s, i) => (typeof s.name === "string" && s.name ? s.name : `source${i}`)),
			routes: exportedRoutes.map((r, i) => (typeof r.name === "string" && r.name ? r.name : `route${i}`)),
			schedules: exportedSchedules.map((s, i) => (typeof s.name === "string" && s.name ? s.name : `schedule${i}`)),
		};

		const requiredEnv = [...requiredEnvSet].sort();
		const template: PineAgentTemplate = {
			...(includeDefaults
				? {
						tools: Array.isArray(rawAgent.tools) ? rawAgent.tools.map(String) : (agent.tools ?? [...AGENT_TOOLS]),
						...(agent.color ? { color: agent.color } : {}),
						notify: agent.notify,
						...(typeof rawAgent.model === "string" ? { model: rawAgent.model } : {}),
						...(typeof rawAgent.thinking === "string" ? { thinking: rawAgent.thinking } : {}),
						...(typeof rawAgent.mode === "string" ? { mode: rawAgent.mode } : {}),
					}
				: {}),
			sources: exportedSources,
			routes: exportedRoutes,
			schedules: exportedSchedules,
			requiredEnv,
		};
		const templateText = `${JSON.stringify(template, null, 2)}\n`;
		scanTextForSecrets(templateText, PINE_TEMPLATE_REL, envSecrets);
		fs.writeFileSync(path.join(stageDir, PINE_TEMPLATE_REL), templateText, { mode: 0o600 });

		// 6. plugin.json (Agent Plugins 1.1.0).
		const bundleName = agentId.toLowerCase().replace(/_/g, "-");
		const description = purposeOf(agent) || agent.description || undefined;
		const pineExt: PineBundleExtension = {
			schemaVersion: 1,
			template: PINE_TEMPLATE_REL,
			workspaceFiles,
			...(includedFiles.length ? { includedFiles } : {}),
		};
		const manifest: AgentPluginManifest = {
			$schema: AGENT_PLUGIN_SCHEMA,
			name: bundleName,
			version,
			...(description ? { description } : {}),
			extensions: {
				[PINE_EXTENSION_KEY]: pineExt,
			},
		};
		const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
		scanTextForSecrets(manifestText, "plugin.json", envSecrets);
		fs.writeFileSync(path.join(stageDir, "plugin.json"), manifestText, { mode: 0o600 });

		// Validate our own output before committing or streaming.
		validateAgentBundle(stageDir);

		return {
			stageDir,
			result: {
				agentId,
				manifest,
				skills: exportedSkills,
				mcpServers: exportedMcpNames,
				workspaceFiles,
				includedFiles,
				automations,
				requiredEnv,
			},
		};
	} catch (e) {
		fs.rmSync(stageDir, { recursive: true, force: true });
		throw e;
	}
}

/**
 * Validate and preview an agent export without writing any output files.
 * Runs the same confinement, path normalization, manifest validation, and secret scanning as a real export.
 */
export async function previewExportAgentBundle(
	cfg: PineConfig,
	agentId: string,
	options: ExportAgentOptions = {},
): Promise<ExportAgentPreviewResult> {
	const { stageDir, result } = await stageAgentBundle(cfg, agentId, options);
	try {
		return {
			...result,
			filename: `${result.manifest.name}.pine-agent.zip`,
			...(result.manifest.description ? { description: result.manifest.description } : {}),
			version: result.manifest.version ?? options.version ?? "1.0.0",
			dryRun: true,
		};
	} finally {
		fs.rmSync(stageDir, { recursive: true, force: true });
	}
}

/**
 * Export an existing Pine agent as an Agent Plugins 1.1.0 directory.
 * Never exports `.env`, `USER.md`, `MEMORY.md` (unless `includeMemory: true`), `sessions/`, `auth.json`,
 * global `TOOLS.md`, or any detected secret value.
 */
export async function exportAgentBundle(cfg: PineConfig, agentId: string, outDir: string, options: ExportAgentOptions = {}): Promise<ExportAgentResult> {
	const { stageDir, result } = await stageAgentBundle(cfg, agentId, options);
	try {
		const targetOut = path.resolve(expandHome(outDir));
		copyDirRecursive(stageDir, targetOut);
		return { ...result, outDir: targetOut };
	} finally {
		fs.rmSync(stageDir, { recursive: true, force: true });
	}
}

/**
 * Export an existing Pine agent as in-memory `ZipEntry[]` for streaming a `.pine-agent.zip` archive via `writeZip`.
 * Applies the exact same confinement, exclusion, and secret-scanning checks as `exportAgentBundle`.
 */
export async function exportAgentBundleZipEntries(
	cfg: PineConfig,
	agentId: string,
	options: ExportAgentOptions = {},
): Promise<ExportAgentZipResult> {
	const { stageDir, result } = await stageAgentBundle(cfg, agentId, options);
	try {
		const stageReal = realish(stageDir);
		const entries: ZipEntry[] = [];
		let totalBytes = 0;

		const walk = (dir: string, relPrefix = "") => {
			const children = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of children) {
				const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
				const full = path.join(dir, entry.name);
				const st = fs.lstatSync(full);
				if (st.isSymbolicLink() || !isInside(stageReal, realish(full))) {
					throw new Error(`refused export: "${rel}" escapes bundle root`);
				}
				if (st.isDirectory()) {
					walk(full, rel);
				} else if (st.isFile()) {
					if (st.size > MAX_ZIP_EXPORT_BYTES - totalBytes) {
						throw new Error("exported bundle exceeds maximum ZIP size (50 MB)");
					}
					const data = fs.readFileSync(full);
					totalBytes += data.length;
					entries.push({ name: cleanZipName(rel, false), data, mtime: st.mtime });
				}
			}
		};
		walk(stageDir);

		return {
			filename: `${result.manifest.name}.pine-agent.zip`,
			entries,
			result,
		};
	} finally {
		fs.rmSync(stageDir, { recursive: true, force: true });
	}
}

export function isGitSource(source: string): boolean {
	const s = source.trim();
	if (!s || s.startsWith("-")) return false;
	return s.startsWith("git:") || s.startsWith("https://") || s.startsWith("http://") || s.startsWith("ssh://") || s.startsWith("file://") || s.endsWith(".git");
}

/** Return the 40-char git HEAD commit SHA if `dir` is a git checkout, otherwise `undefined`. */
export function tryGitHead(dir: string): string | undefined {
	if (!fs.existsSync(path.join(dir, ".git"))) return undefined;
	try {
		const sha = execFileSync("git", [...SAFE_GIT_ARGS, "-C", dir, "rev-parse", "HEAD"], {
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 10_000,
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		})
			.toString("utf8")
			.trim();
		return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
	} catch {
		return undefined;
	}
}

export function cloneGitBundle(source: string, options?: { ref?: string; sha?: string }): string {
	const s = source.trim();
	if (!s || s.startsWith("-") || /[\s\u0000-\u001f]/.test(s) || s.startsWith("ext::") || s.startsWith("fd::")) {
		throw new Error(`unsafe git source: "${source}"`);
	}
	let cloneUrl = s;
	let ref = options?.ref?.trim() || undefined;
	const sha = options?.sha?.trim() || undefined;
	if (ref && (ref.startsWith("-") || /[\s\u0000-\u001f]/.test(ref))) {
		throw new Error(`unsafe git ref: "${ref}"`);
	}
	if (sha && !/^[0-9a-f]{40}$/i.test(sha)) {
		throw new Error(`invalid git commit sha: "${sha}"`);
	}
	if (s.startsWith("git:")) {
		const spec = s.slice(4);
		const at = spec.lastIndexOf("@");
		if (at > 0) {
			cloneUrl = `https://${spec.slice(0, at)}`;
			if (!ref) ref = spec.slice(at + 1);
		} else {
			cloneUrl = `https://${spec}`;
		}
	}
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-bundle-git-"));
	const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
	const execGit = (args: string[], cwd?: string) =>
		execFileSync("git", [...SAFE_GIT_ARGS, ...args], {
			cwd,
			stdio: "pipe",
			timeout: 60_000,
			env: gitEnv,
		});
	try {
		if (sha) {
			execGit(["init"], tmpDir);
			execGit(["remote", "add", "origin", "--", cloneUrl], tmpDir);
			try {
				execGit(["fetch", "--depth", "1", "origin", sha], tmpDir);
			} catch {
				if (ref) {
					execGit(["fetch", "--depth", "1", "origin", ref], tmpDir);
				} else {
					execGit(["fetch", "origin"], tmpDir);
				}
			}
			execGit(["checkout", "--detach", sha], tmpDir);
		} else {
			execGit(["clone", "--depth", "1", ...(ref ? ["--branch", ref] : []), "--", cloneUrl, tmpDir]);
		}
		return tmpDir;
	} catch (e) {
		fs.rmSync(tmpDir, { recursive: true, force: true });
		throw new Error(`failed to clone bundle from "${source}": ${errText(e)}`);
	}
}

/** Collect all sorted unique env var names referenced across a validated bundle's template and `mcp.json`. */
export function collectBundleRequiredEnv(validated: ValidatedAgentBundle): string[] {
	const requiredEnvSet = new Set<string>(validated.template?.requiredEnv ?? []);
	if (validated.mcp) collectEnvRefs(validated.mcp.mcpServers, requiredEnvSet);
	if (validated.template) {
		collectEnvRefs(validated.template.sources, requiredEnvSet);
		collectEnvRefs(validated.template.routes, requiredEnvSet);
		collectEnvRefs(validated.template.schedules, requiredEnvSet);
	}
	return [...requiredEnvSet].sort();
}

export function scanBundleForHardcodedSecrets(
	bundleRoot: string,
	validated: ValidatedAgentBundle,
	options: { scanSkillContents?: boolean } = {},
): void {
	const scanSkillContents = options.scanSkillContents !== false;
	const emptyEnv = new Map<string, string>();
	for (const candidate of PLUGIN_MANIFEST_PATHS) {
		const pluginPath = resolveConfined(bundleRoot, candidate.rel, candidate.rel);
		if (fs.existsSync(pluginPath) && fs.statSync(pluginPath).isFile()) {
			scanTextForSecrets(fs.readFileSync(pluginPath, "utf8"), candidate.rel, emptyEnv);
			break;
		}
	}
	const lockPath = resolveConfined(bundleRoot, SKILLS_LOCK_FILE, SKILLS_LOCK_FILE);
	if (fs.existsSync(lockPath) && fs.statSync(lockPath).isFile()) {
		scanTextForSecrets(fs.readFileSync(lockPath, "utf8"), SKILLS_LOCK_FILE, emptyEnv);
	}
	if (validated.mcp) {
		for (const [name, entry] of Object.entries(validated.mcp.mcpServers)) {
			if (isPlainObject(entry.env)) checkSensitiveObjectEntries(entry.env, `mcp.json (${name}).env`);
			if (isPlainObject(entry.headers)) checkSensitiveObjectEntries(entry.headers, `mcp.json (${name}).headers`);
			scanTextForSecrets(JSON.stringify(entry), `mcp.json (${name})`, emptyEnv);
		}
	}
	const walkSkills = (dir: string, labelPrefix: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			const rel = `${labelPrefix}/${entry.name}`;
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink()) throw new Error(`refused plugin: "${rel}" is a symlink`);
			if (st.isDirectory()) walkSkills(full, rel);
			else if (st.isFile() && scanSkillContents) {
				const buf = fs.readFileSync(full);
				if (!isBinaryBuffer(buf)) scanTextForSecrets(buf.toString("utf8"), rel, emptyEnv);
			}
		}
	};
	for (const sk of validated.skills) {
		walkSkills(sk.dir, `skills/${sk.name}`);
	}
}

export function writeAtomicJson(file: string, data: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
	fs.renameSync(tmp, file);
}

export function copyTreeNoSymlinks(srcDir: string, dstDir: string, rootReal: string): void {
	fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		if (entry.name === ".git") continue;
		const src = path.join(srcDir, entry.name);
		const dst = path.join(dstDir, entry.name);
		const st = fs.lstatSync(src);
		if (st.isSymbolicLink()) throw new Error(`refused plugin file: "${entry.name}" is a symlink`);
		if (!isInside(rootReal, realish(src))) throw new Error(`refused plugin file: "${entry.name}" escapes plugin root`);
		if (st.isDirectory()) copyTreeNoSymlinks(src, dst, rootReal);
		else if (st.isFile()) {
			const buf = fs.readFileSync(src);
			const mode = st.mode & 0o100 ? 0o700 : 0o600;
			fs.writeFileSync(dst, buf, { mode });
		}
	}
}

export function rewriteRouteAgentId(route: Record<string, unknown>, fromId: string | undefined, toId: string): Record<string, unknown> {
	const out: Record<string, unknown> = { ...route, enabled: false };
	if (out.of !== undefined) out.of = toId;
	if (out.agent !== undefined && (!fromId || out.agent === fromId)) out.agent = toId;
	if (out.run && typeof out.run === "object" && !Array.isArray(out.run)) {
		const run = { ...(out.run as Record<string, unknown>) };
		if (run.agent !== undefined && (!fromId || run.agent === fromId)) run.agent = toId;
		out.run = run;
	}
	if (fromId && fromId !== toId) {
		const rewriteTopic = (t: string) => {
			const segs = t.split("/");
			if (segs[0] === "agent" && segs[1] === fromId) segs[1] = toId;
			return segs.map((seg) => (seg.endsWith(`@${fromId}`) ? `${seg.slice(0, -fromId.length)}${toId}` : seg)).join("/");
		};
		if (Array.isArray(out.on)) out.on = out.on.map((t) => (typeof t === "string" ? rewriteTopic(t) : t));
		else if (typeof out.on === "string") out.on = rewriteTopic(out.on);
	}
	return out;
}

/**
 * Relocate catalog provenance files after an agent directory is renamed (`fromId` -> `toId`):
 * - Rewrites expanded `${PINE_WORKSPACE}` paths inside `origin-base/` and the matching tracked
 *   workspace files so `catalog_sync` does not report spurious `upstream-only` diffs.
 * - Rewrites agent IDs and workspace paths inside `imported-disabled.json` if present.
 * Never follows symlinks, never touches binary files, `MEMORY.md`, or `.env`.
 */
export function relocateCatalogFilesOnRename(
	agentDir: string,
	oldWorkspaces: string[],
	newWorkspace: string,
	fromId: string,
	toId: string,
): void {
	const replacements = [...new Set(oldWorkspaces.filter((w) => Boolean(w) && w !== newWorkspace))].sort(
		(a, b) => b.length - a.length,
	);
	const replaceWorkspace = (text: string): string => {
		let next = text;
		for (const oldWs of replacements) next = next.split(oldWs).join(newWorkspace);
		return next;
	};
	const rewriteTextFile = (filePath: string, rootReal: string): void => {
		if (!fs.existsSync(filePath)) return;
		const st = fs.lstatSync(filePath);
		if (st.isSymbolicLink() || !st.isFile()) return;
		if (!isInside(rootReal, realish(filePath))) return;
		const buf = fs.readFileSync(filePath);
		if (isBinaryBuffer(buf)) return;
		const before = buf.toString("utf8");
		const after = replaceWorkspace(before);
		if (after !== before) fs.writeFileSync(filePath, after, { mode: st.mode & 0o777 });
	};

	const agentReal = realish(agentDir);
	const disabledFile = path.join(agentDir, DISABLED_IMPORTS_FILE);
	if (fs.existsSync(disabledFile)) {
		const st = fs.lstatSync(disabledFile);
		if (!st.isSymbolicLink() && st.isFile() && isInside(agentReal, realish(disabledFile))) {
			try {
				const raw = JSON.parse(fs.readFileSync(disabledFile, "utf8")) as Record<string, unknown>;
				if (isPlainObject(raw)) {
					const updated: Record<string, unknown> = { ...raw };
					if (Array.isArray(raw.routes)) {
						updated.routes = raw.routes.map((r) =>
							isPlainObject(r) ? mapStrings(rewriteRouteAgentId(r, fromId, toId), replaceWorkspace) : r,
						);
					}
					if (Array.isArray(raw.schedules)) {
						updated.schedules = raw.schedules.map((s) => (isPlainObject(s) ? mapStrings(s, replaceWorkspace) : s));
					}
					fs.writeFileSync(disabledFile, `${JSON.stringify(updated, null, 2)}\n`, { mode: st.mode & 0o777 });
				}
			} catch {
				// Leave malformed JSON untouched.
			}
		}
	}

	if (replacements.length === 0) return;

	const originBaseDir = path.join(agentDir, ORIGIN_BASE_DIR);
	if (!fs.existsSync(originBaseDir) || fs.lstatSync(originBaseDir).isSymbolicLink() || !fs.statSync(originBaseDir).isDirectory()) {
		return;
	}
	const originBaseReal = realish(originBaseDir);
	const instructionFiles = ["AGENTS.md", "SOUL.md", "TOOLS.md"] as const;
	for (const name of instructionFiles) {
		rewriteTextFile(path.join(originBaseDir, name), originBaseReal);
	}

	const trackedRelFiles: string[] = [];
	const baseFilesDir = path.join(originBaseDir, "files");
	if (fs.existsSync(baseFilesDir) && !fs.lstatSync(baseFilesDir).isSymbolicLink() && fs.statSync(baseFilesDir).isDirectory()) {
		const walkBase = (dir: string, relPrefix = "") => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
				const full = path.join(dir, entry.name);
				const st = fs.lstatSync(full);
				if (st.isSymbolicLink() || !isInside(originBaseReal, realish(full))) continue;
				if (st.isDirectory()) {
					walkBase(full, rel);
				} else if (st.isFile()) {
					rewriteTextFile(full, originBaseReal);
					trackedRelFiles.push(rel);
				}
			}
		};
		walkBase(baseFilesDir);
	}

	if (fs.existsSync(newWorkspace) && !fs.lstatSync(newWorkspace).isSymbolicLink() && fs.statSync(newWorkspace).isDirectory()) {
		const wsReal = realish(newWorkspace);
		for (const name of instructionFiles) {
			rewriteTextFile(path.join(newWorkspace, name), wsReal);
		}
		for (const rel of trackedRelFiles) {
			const baseName = path.basename(rel);
			if (baseName === "MEMORY.md" || baseName === ".env" || baseName.startsWith(".env.")) continue;
			try {
				const target = resolveConfined(newWorkspace, rel, "files");
				rewriteTextFile(target, wsReal);
			} catch {
				// Skip unsafe paths.
			}
		}
	}
}

/**
 * Import an Agent Plugins 1.1.0 bundle from a local directory or git URL into a Pine home.
 * Validates the manifest and paths, installs skills so `loadedFor()` loads them, imports `mcp.json`,
 * keeps `sources`/`routes`/`schedules` disabled/paused by default, and reports missing `.env` keys.
 */
export const MAX_IMPORT_ZIP_BYTES = 50 * 1024 * 1024;

/** Return root `plugin.json` bytes if present, or synthesize an Agent Plugins 1.1.0 `plugin.json` from the validated manifest. */
export function readOrSynthesizePluginJson(bundleRoot: string, manifest: AgentPluginManifest): Buffer {
	const rootPlugin = resolveConfined(bundleRoot, "plugin.json", "plugin.json");
	if (fs.existsSync(rootPlugin) && fs.lstatSync(rootPlugin).isFile()) {
		return fs.readFileSync(rootPlugin);
	}
	const synthesized: AgentPluginManifest = {
		...manifest,
		$schema: isAgentPluginSchema(manifest.$schema) ? manifest.$schema : AGENT_PLUGIN_SCHEMA,
		name: manifest.name,
	};
	return Buffer.from(`${JSON.stringify(synthesized, null, 2)}\n`, "utf8");
}

/** Return the bundle's `mcp.json` or `.mcp.json` bytes when present. */
export function readBundleMcpJson(bundleRoot: string): Buffer | undefined {
	for (const candidate of MCP_JSON_PATHS) {
		const p = resolveConfined(bundleRoot, candidate.rel, candidate.rel);
		if (fs.existsSync(p) && fs.lstatSync(p).isFile()) return fs.readFileSync(p);
	}
	return undefined;
}

/** Copy every validated skill directory (including `.claude/skills/` and marketplace `skillDirs`) into `dstSkillsDir/<slug>` without symlinks. */
export function stageValidatedSkills(bundleRoot: string, validated: ValidatedAgentBundle, dstSkillsDir: string): boolean {
	const bundleReal = realish(bundleRoot);
	const seen = new Set<string>();
	let copied = false;
	for (const sk of validated.skills) {
		const slug = path.basename(sk.dir);
		if (!NAME_RE.test(slug)) continue;
		assertRelativePath(slug, "skill");
		if (seen.has(slug)) continue;
		seen.add(slug);
		copyTreeNoSymlinks(sk.dir, path.join(dstSkillsDir, slug), bundleReal);
		copied = true;
	}
	return copied;
}

function stageBundleSource(source: string): { bundleRoot: string; cleanupDir?: string; clonedDir?: string } {
	if (isGitSource(source)) {
		const dir = cloneGitBundle(source);
		return { bundleRoot: dir, cleanupDir: dir, clonedDir: dir };
	}
	const resolved = path.resolve(expandHome(source));
	if (fs.existsSync(resolved) && fs.statSync(resolved).isFile() && resolved.toLowerCase().endsWith(".zip")) {
		const stat = fs.statSync(resolved);
		if (stat.size > MAX_IMPORT_ZIP_BYTES) {
			throw new Error(`bundle zip archive exceeds ${Math.round(MAX_IMPORT_ZIP_BYTES / (1024 * 1024))} MiB limit`);
		}
		const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-zip-import-"));
		try {
			extractZipToDir(fs.readFileSync(resolved), extractDir, {
				maxArchiveBytes: MAX_IMPORT_ZIP_BYTES,
				maxTotalBytes: MAX_IMPORT_ZIP_BYTES,
			});
		} catch (e) {
			fs.rmSync(extractDir, { recursive: true, force: true });
			throw e;
		}
		return { bundleRoot: extractDir, cleanupDir: extractDir };
	}
	return { bundleRoot: resolved };
}

/**
 * Fetch and stage pinned external skills from `skills-lock.json` into `dstSkillsDir/<slug>`.
 * Groups entries by `(cloneUrl, commit, ref)` so each repository is cloned at most once,
 * verifies path confinement, symlink absence, and valid `SKILL.md` frontmatter, and cleans up temp clones.
 */
export function stageLockedSkills(
	entries: readonly LockedSkillEntry[],
	dstSkillsDir: string,
	options?: { clone?: (source: string, opts?: { ref?: string; sha?: string }) => string },
): string[] {
	if (entries.length === 0) return [];
	const cloneFn = options?.clone ?? cloneGitBundle;
	const ownsClone = !options?.clone;
	const groups = new Map<string, { cloneUrl: string; ref?: string; commit?: string; items: LockedSkillEntry[] }>();
	for (const entry of entries) {
		const key = `${entry.cloneUrl}\0${entry.commit ?? ""}\0${entry.ref ?? ""}`;
		let group = groups.get(key);
		if (!group) {
			group = { cloneUrl: entry.cloneUrl, ref: entry.ref, commit: entry.commit, items: [] };
			groups.set(key, group);
		}
		group.items.push(entry);
	}

	const createdDirs: string[] = [];
	const dstRootReal = realish(dstSkillsDir);
	try {
		for (const group of groups.values()) {
			const repoDir = cloneFn(group.cloneUrl, { ref: group.ref, sha: group.commit });
			try {
				const repoReal = realish(repoDir);
				for (const entry of group.items) {
					const label = `${SKILLS_LOCK_FILE} skill "${entry.name}"`;
					let skillDir: string | undefined;
					if (entry.skillPath) {
						let relDir: string;
						if (entry.skillPath === "SKILL.md") relDir = ".";
						else if (entry.skillPath.endsWith("/SKILL.md")) relDir = entry.skillPath.slice(0, -"/SKILL.md".length);
						else relDir = entry.skillPath;
						skillDir = relDir === "." ? repoDir : resolveConfined(repoDir, relDir, `${label} path`);
					} else {
						const candidates = [`skills/${entry.name}`, `shared/skills/${entry.name}`, `.agents/skills/${entry.name}`, entry.name, "."];
						for (const rel of candidates) {
							const dir = rel === "." ? repoDir : resolveConfined(repoDir, rel, `${label} path`);
							if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
							if (!fs.existsSync(path.join(dir, "SKILL.md"))) continue;
							skillDir = dir;
							break;
						}
					}
					if (!skillDir || !fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
						throw new Error(`${label}: skill directory not found in ${entry.source}`);
					}
					const skillReal = realish(skillDir);
					if (!isInside(repoReal, skillReal)) {
						throw new Error(`${label}: resolved path escapes cloned repository`);
					}
					const loaded = loadSkillsFromDir({ dir: skillDir, source: "package" }).skills;
					const matched = loaded.find((sk) => sk.name === entry.name) ?? (loaded.length === 1 ? loaded[0] : undefined);
					if (!matched) {
						throw new Error(`${label}: no valid SKILL.md found in ${entry.source}${entry.skillPath ? ` (${entry.skillPath})` : ""}`);
					}
					if (!isInside(skillReal, realish(matched.baseDir)) || !isInside(skillReal, realish(matched.filePath))) {
						throw new Error(`${label}: SKILL.md escapes skill directory`);
					}
					const dstDir = path.join(dstSkillsDir, entry.name);
					if (!isInside(dstRootReal, realish(dstDir))) {
						throw new Error(`${label}: destination escapes skills directory`);
					}
					fs.mkdirSync(dstSkillsDir, { recursive: true, mode: 0o700 });
					copyTreeNoSymlinks(skillDir, dstDir, repoReal);
					createdDirs.push(dstDir);
				}
			} finally {
				if (ownsClone) {
					try {
						fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
					} catch {}
				}
			}
		}
		return createdDirs;
	} catch (e) {
		for (const dir of createdDirs) {
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {}
		}
		throw e;
	}
}

/** Write a clean `origin-base/` snapshot from a validated bundle for future 3-way syncs. */
export function snapshotOriginBase(
	bundleRoot: string,
	validated: ValidatedAgentBundle,
	originBaseDir: string,
	workspace: string,
	home: string,
	resolvedAgentsMd?: string,
): void {
	const bundleReal = realish(bundleRoot);
	fs.mkdirSync(originBaseDir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(originBaseDir, "plugin.json"), readOrSynthesizePluginJson(bundleRoot, validated.manifest), { mode: 0o600 });

	const agentsSrc = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/AGENTS.md`, "AGENTS.md");
	if (fs.existsSync(agentsSrc) && fs.statSync(agentsSrc).isFile()) {
		fs.writeFileSync(
			path.join(originBaseDir, "AGENTS.md"),
			resolvedAgentsMd ?? resolveImportText(fs.readFileSync(agentsSrc, "utf8"), workspace, home),
			{ mode: 0o600 },
		);
	}

	for (const name of ["SOUL.md", "TOOLS.md", "MEMORY.md"] as const) {
		const src = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/${name}`, name);
		if (fs.existsSync(src) && fs.statSync(src).isFile()) {
			const text = resolveImportText(fs.readFileSync(src, "utf8"), workspace, home);
			fs.writeFileSync(path.join(originBaseDir, name), text, { mode: 0o600 });
		}
	}

	const tplRel = validated.pineExtension?.template ?? PINE_TEMPLATE_REL;
	const tplSrc = resolveConfined(bundleRoot, tplRel, "agent-template.json");
	if (fs.existsSync(tplSrc) && fs.statSync(tplSrc).isFile()) {
		fs.writeFileSync(path.join(originBaseDir, "agent-template.json"), fs.readFileSync(tplSrc), { mode: 0o600 });
	}

	const mcpBytes = readBundleMcpJson(bundleRoot);
	if (mcpBytes) {
		fs.writeFileSync(path.join(originBaseDir, "mcp.json"), mcpBytes, { mode: 0o600 });
	}

	const lockSrc = resolveConfined(bundleRoot, SKILLS_LOCK_FILE, SKILLS_LOCK_FILE);
	if (fs.existsSync(lockSrc) && fs.statSync(lockSrc).isFile()) {
		fs.writeFileSync(path.join(originBaseDir, SKILLS_LOCK_FILE), fs.readFileSync(lockSrc), { mode: 0o600 });
	}

	const extraDir = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/files`, `${PINE_EXTENSION_KEY}/files`);
	if (fs.existsSync(extraDir) && fs.statSync(extraDir).isDirectory()) {
		const baseFilesDir = path.join(originBaseDir, "files");
		const walkBaseExtra = (dir: string, relPrefix = "") => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
				assertRelativePath(rel, "files");
				const src = path.join(dir, entry.name);
				const dst = path.resolve(baseFilesDir, rel);
				const st = fs.lstatSync(src);
				if (st.isSymbolicLink()) throw new Error(`refused bundle file: "${rel}" is a symlink`);
				if (!isInside(bundleReal, realish(src))) throw new Error(`refused bundle file: "${rel}" escapes bundle root`);
				if (st.isDirectory()) {
					fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
					walkBaseExtra(src, rel);
				} else if (st.isFile()) {
					fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
					const buf = fs.readFileSync(src);
					if (isBinaryBuffer(buf)) fs.writeFileSync(dst, buf, { mode: 0o600 });
					else fs.writeFileSync(dst, resolveImportText(buf.toString("utf8"), workspace, home), { mode: 0o600 });
				}
			}
		};
		walkBaseExtra(extraDir);
	}

	stageValidatedSkills(bundleRoot, validated, path.join(originBaseDir, "skills"));
}

export async function importAgentBundle(cfg: PineConfig, source: string, options: ImportAgentOptions = {}): Promise<ImportAgentResult> {
	const dryRun = options.dryRun === true;
	const { bundleRoot, cleanupDir, clonedDir } = stageBundleSource(source);

	try {
		const validated = validateAgentBundle(bundleRoot, options.validateOptions);
		const { manifest, template, mcp, skills, lockedSkills } = validated;

		const bundledSlugs = new Set(skills.map((s) => path.basename(s.dir)));
		const bundledNames = new Set(skills.map((s) => s.name));
		const pendingLockedSkills = lockedSkills.filter((l) => !bundledSlugs.has(l.name) && !bundledNames.has(l.name));
		const lockedSkillSummaries = pendingLockedSkills.map(toLockedSkillSummary);

		const targetId = (options.id ?? manifest.name).trim();
		checkAgentId(cfg, targetId);

		const agentDir = path.join(cfg.home, "agents", targetId);
		const workspace = path.join(agentDir, "workspace");
		const pkgName = manifest.name;
		const pluginRoot = path.join(storeDir(cfg, { dir: agentDir } as AgentConfig), "local", pkgName);
		const pluginData = path.join(cfg.dataDir, "plugins", targetId, pkgName);

		// Collect all required env vars across template + mcp.json.
		const requiredEnvSet = new Set<string>(template?.requiredEnv ?? []);
		if (mcp) collectEnvRefs(mcp.mcpServers, requiredEnvSet);
		if (template) {
			collectEnvRefs(template.sources, requiredEnvSet);
			collectEnvRefs(template.routes, requiredEnvSet);
			collectEnvRefs(template.schedules, requiredEnvSet);
		}
		const requiredEnv = [...requiredEnvSet].sort();

		// Check which required env vars are missing from <home>/.env (never exposing values).
		const fileEnv = readEnvFile(path.join(cfg.home, ".env"));
		const presentEnv = new Set(Object.entries(fileEnv).filter(([, v]) => v !== "").map(([k]) => k));

		const skillNames = [...new Set([...skills.map((s) => s.name), ...pendingLockedSkills.map((s) => s.name)])].sort();
		const mcpServerNames = Object.keys(mcp?.mcpServers ?? {}).sort();
		const disabledItems: DisabledItems = {
			sources: (template?.sources ?? []).map((s, i) => (typeof s.name === "string" && s.name ? s.name : `source${i}`)),
			routes: (template?.routes ?? []).map((r, i) => (typeof r.name === "string" && r.name ? r.name : `route${i}`)),
			schedules: (template?.schedules ?? []).map((s, i) => (typeof s.name === "string" && s.name ? s.name : `schedule${i}`)),
		};

		if (dryRun) {
			return {
				id: targetId,
				...(manifest.description ? { description: manifest.description } : {}),
				...(manifest.version ? { version: manifest.version } : {}),
				workspace,
				skills: skillNames,
				...(lockedSkillSummaries.length ? { lockedSkills: lockedSkillSummaries } : {}),
				mcpServers: mcpServerNames,
				requiredEnv,
				missingEnv: requiredEnv.filter((k) => !presentEnv.has(k)),
				disabledItems,
				...(validated.warnings.length ? { warnings: validated.warnings } : {}),
				...(validated.ignoredComponents.length ? { ignoredComponents: validated.ignoredComponents } : {}),
				dryRun: true,
			};
		}

		// Save user-supplied secrets (strictly filtered to this bundle's requiredEnv) before creating/reloading the agent.
		if (options.env) {
			const keptEnv: Record<string, string> = {};
			for (const [k, v] of Object.entries(options.env)) {
				if (!requiredEnvSet.has(k) || !ENV_NAME_RE.test(k) || typeof v !== "string") continue;
				if (/[\r\n]/.test(v)) throw new Error(`env variable "${k}" cannot contain a line break`);
				const trimmed = v.trim();
				if (!trimmed) continue;
				keptEnv[k] = trimmed;
			}
			const keptVals = Object.values(keptEnv);
			if (keptVals.length > 0) {
				for (const val of keptVals) {
					if (val.length >= 8 && !cfg.secrets.includes(val)) cfg.secrets.push(val);
				}
				options.onSecrets?.(keptVals);
				setEnv(cfg.home, keptEnv);
				for (const k of Object.keys(keptEnv)) presentEnv.add(k);
			}
		}
		const missingEnv = requiredEnv.filter((k) => !presentEnv.has(k));

		// Resolve AGENTS.md instructions.
		const agentsMdPath = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/AGENTS.md`, "AGENTS.md");
		const rawAgentsMd = fs.existsSync(agentsMdPath)
			? resolveImportText(fs.readFileSync(agentsMdPath, "utf8"), workspace, cfg.home)
			: instructionsWith(targetId, manifest.description ?? `Agent imported from ${manifest.name}`, "");

		// Create the agent using Pine's canonical creator.
		const created = createAgent(cfg, {
			id: targetId,
			instructions: rawAgentsMd,
			tools: template?.tools,
			color: template?.color,
			notify: template?.notify,
			model: template?.model,
		});

		try {
			// Copy optional SOUL.md, TOOLS.md, MEMORY.md.
			for (const name of ["SOUL.md", "TOOLS.md", "MEMORY.md"] as const) {
				const src = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/${name}`, name);
				if (fs.existsSync(src) && fs.statSync(src).isFile()) {
					const text = resolveImportText(fs.readFileSync(src, "utf8"), workspace, cfg.home);
					fs.writeFileSync(path.join(workspace, name), text, { mode: 0o600 });
				}
			}

			// Copy optional dev.pmndre.pine/files/ into workspace.
			const extraDir = resolveConfined(bundleRoot, `${PINE_EXTENSION_KEY}/files`, "files");
			if (fs.existsSync(extraDir) && fs.statSync(extraDir).isDirectory()) {
				const wsReal = realish(workspace);
				const walkExtra = (dir: string, relPrefix = "") => {
					for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
						const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
						assertRelativePath(rel, "files");
						const src = path.join(dir, entry.name);
						const dst = path.resolve(workspace, rel);
						if (!isInside(wsReal, realish(dst))) throw new Error(`imported file "${rel}" escapes workspace`);
						const st = fs.lstatSync(src);
						if (st.isSymbolicLink()) throw new Error(`imported file "${rel}" cannot be a symlink`);
						if (st.isDirectory()) {
							fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
							walkExtra(src, rel);
						} else if (st.isFile()) {
							fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
							const buf = fs.readFileSync(src);
							if (isBinaryBuffer(buf)) fs.writeFileSync(dst, buf, { mode: 0o600 });
							else fs.writeFileSync(dst, resolveImportText(buf.toString("utf8"), workspace, cfg.home), { mode: 0o600 });
						}
					}
				};
				walkExtra(extraDir);
			}

			// Stage plugin.json + skills/ (never untrusted host JS extensions) and install into agents/<id>/packages/local/<pkgName>
			// so loadedFor(cfg, agent) and listExtensions(cfg, agent) load all bundle skills seamlessly.
			const pkgStageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pine-pkg-stage-"));
			try {
				const pkgStage = path.join(pkgStageRoot, pkgName);
				fs.mkdirSync(pkgStage, { recursive: true, mode: 0o700 });
				fs.writeFileSync(path.join(pkgStage, "plugin.json"), readOrSynthesizePluginJson(bundleRoot, manifest), { mode: 0o600 });
				const pkgSkillsDir = path.join(pkgStage, "skills");
				stageValidatedSkills(bundleRoot, validated, pkgSkillsDir);
				stageLockedSkills(pendingLockedSkills, pkgSkillsDir);
				const proposal = await propose(pkgStage);
				await install(cfg, proposal, created);
			} finally {
				fs.rmSync(pkgStageRoot, { recursive: true, force: true });
			}

			// Resolve MCP servers and disabled sources into agent.json.
			let usesPluginData = false;
			const placeholderVars = {
				PINE_WORKSPACE: workspace,
				PINE_HOME: cfg.home,
				PLUGIN_ROOT: pluginRoot,
				PLUGIN_DATA: pluginData,
			};
			const resolvePlaceholders = (v: unknown): unknown =>
				mapStrings(v, (s) => {
					if (s.includes("${PLUGIN_DATA}")) usesPluginData = true;
					return resolvePathPlaceholders(s, placeholderVars);
				});

			const importedMcp: Record<string, McpServerConfig> = {};
			for (const [name, server] of Object.entries(mcp?.mcpServers ?? {})) {
				const expanded = resolveMcpServerPlaceholders(server, placeholderVars, validated.mcpStrict === true, (kind) => {
					if (kind === "data") usesPluginData = true;
				});
				const resolved = makeMissingEnvSoft(expanded, presentEnv) as McpServerConfig;
				importedMcp[name] = resolved;
			}
			if (usesPluginData) fs.mkdirSync(pluginData, { recursive: true, mode: 0o700 });

			const importedSources: Record<string, Record<string, unknown>> = {};
			for (let i = 0; i < (template?.sources ?? []).length; i++) {
				const rawSrc = template!.sources[i];
				const name = typeof rawSrc.name === "string" && rawSrc.name ? rawSrc.name : `source${i}`;
				const copy = { ...rawSrc };
				delete copy.name;
				copy.enabled = false;
				importedSources[name] = makeMissingEnvSoft(resolvePlaceholders(copy), presentEnv) as Record<string, unknown>;
			}

			editJson(path.join(agentDir, "agent.json"), (json) => {
				if (template?.thinking && THINKING.includes(template.thinking)) json.thinking = template.thinking;
				if (template?.mode && MODES.includes(template.mode as any)) json.mode = template.mode;
				if (Object.keys(importedMcp).length > 0) json.mcp = { ...(json.mcp ?? {}), ...importedMcp };
				if (Object.keys(importedSources).length > 0) {
					json.sources = { ...(json.sources ?? {}), ...importedSources };
					json.subscriptionsPaused = true;
				}
			});

			// Preserve imported routes & schedules in disabled state without activating them in pine.json / agent.json.
			const disabledRoutes = (template?.routes ?? []).map((r) => rewriteRouteAgentId(r, manifest.name, targetId));
			const disabledSchedules = (template?.schedules ?? []).map((s) => ({ ...s, enabled: false }));
			if (disabledRoutes.length > 0 || disabledSchedules.length > 0) {
				fs.writeFileSync(
					path.join(agentDir, DISABLED_IMPORTS_FILE),
					`${JSON.stringify({ routes: disabledRoutes, schedules: disabledSchedules }, null, 2)}\n`,
					{ mode: 0o600 },
				);
			}

			// Record provenance (`origin.json`) and save a clean baseline snapshot (`origin-base/`) for future 3-way updates.
			const detectedKind: BundleKind = validated.pineExtension ? "agent" : "plugin";
			const detectedCommit = options.provenance?.commit ?? tryGitHead(clonedDir ?? bundleRoot);
			const provenance: BundleProvenance = {
				...(options.provenance?.catalog ? { catalog: options.provenance.catalog } : {}),
				source: options.provenance?.source ?? source,
				plugin: options.provenance?.plugin ?? manifest.name,
				...(options.provenance?.version ?? manifest.version ? { version: options.provenance?.version ?? manifest.version } : {}),
				...(detectedCommit ? { commit: detectedCommit } : {}),
				importedAt: options.provenance?.importedAt ?? new Date().toISOString(),
				kind: options.provenance?.kind ?? detectedKind,
			};
			writeAtomicJson(path.join(agentDir, ORIGIN_FILE), provenance);
			snapshotOriginBase(bundleRoot, validated, path.join(agentDir, ORIGIN_BASE_DIR), workspace, cfg.home, rawAgentsMd);

			// Verify the imported agent passes Pine's real configuration loader.
			const reloaded = reloadAgent(cfg, targetId);
			cfg.agents[targetId] = reloaded;

			return {
				id: targetId,
				...(manifest.description ? { description: manifest.description } : {}),
				...(manifest.version ? { version: manifest.version } : {}),
				workspace: reloaded.workspace,
				skills: skillNames,
				...(lockedSkillSummaries.length ? { lockedSkills: lockedSkillSummaries } : {}),
				mcpServers: mcpServerNames,
				requiredEnv,
				missingEnv,
				disabledItems,
				...(validated.warnings.length ? { warnings: validated.warnings } : {}),
				...(validated.ignoredComponents.length ? { ignoredComponents: validated.ignoredComponents } : {}),
				dryRun: false,
			};
		} catch (e) {
			fs.rmSync(agentDir, { recursive: true, force: true });
			delete cfg.agents[targetId];
			throw e;
		}
	} finally {
		if (cleanupDir) {
			try {
				fs.rmSync(cleanupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			} catch {}
		}
	}
}

/**
 * Attach a standard Agent Plugins 1.0.0/1.1.0 bundle (skills + MCP servers) to an existing Pine agent
 * without creating a new agent. Enforces symlink/path/secret checks, refuses skill and MCP server
 * collisions, saves accepted secrets to `<home>/.env`, and records provenance in `attached-plugins.json`.
 */
export async function attachPluginToAgent(cfg: PineConfig, source: string, options: AttachPluginOptions = {}): Promise<AttachPluginResult> {
	const targetAgentId = (options.agentId ?? mainAgentId(cfg)).trim();
	if (!Object.hasOwn(cfg.agents, targetAgentId)) {
		throw new Error(`unknown agent "${targetAgentId}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
	}
	const agent = cfg.agents[targetAgentId];
	const dryRun = options.dryRun === true;
	const { bundleRoot, cleanupDir, clonedDir } = stageBundleSource(source);

	try {
		const validated = validateAgentBundle(bundleRoot, options.validateOptions);
		// Third-party skills frequently include example Bearer tokens or sample secrets in docs;
		// still enforce hardcoded-secret scanning on plugin.json/mcp.json and block symlinks in skills/.
		scanBundleForHardcodedSecrets(bundleRoot, validated, { scanSkillContents: false });
		const { manifest, mcp, skills, lockedSkills } = validated;

		// Check skill slugs and detect collisions before touching disk.
		const targetSkillsRoot = agentSkillsDir(agent);
		const targetSkillsReal = realish(targetSkillsRoot);
		const skillTargets: Array<{ slug: string; name: string; srcDir: string; dstDir: string }> = [];
		const skillCollisions: string[] = [];
		const seenSlugs = new Set<string>();
		for (const sk of skills) {
			const slug = path.basename(sk.dir);
			if (!NAME_RE.test(slug)) throw new Error(`invalid skill folder name "${slug}" in plugin "${manifest.name}"`);
			assertRelativePath(slug, "skill");
			if (seenSlugs.has(slug)) continue;
			seenSlugs.add(slug);
			const dstDir = path.join(targetSkillsRoot, slug);
			if (!isInside(targetSkillsReal, realish(dstDir))) {
				throw new Error(`skill "${slug}" escapes target agent skills directory`);
			}
			if (fs.existsSync(dstDir)) skillCollisions.push(slug);
			skillTargets.push({ slug, name: sk.name, srcDir: sk.dir, dstDir });
		}
		const bundledNames = new Set(skillTargets.map((s) => s.name));
		const pendingLockedSkills = lockedSkills.filter((l) => !seenSlugs.has(l.name) && !bundledNames.has(l.name));
		const lockedSkillSummaries = pendingLockedSkills.map(toLockedSkillSummary);
		for (const locked of pendingLockedSkills) {
			const dstDir = path.join(targetSkillsRoot, locked.name);
			if (!isInside(targetSkillsReal, realish(dstDir))) {
				throw new Error(`skill "${locked.name}" escapes target agent skills directory`);
			}
			if (fs.existsSync(dstDir)) skillCollisions.push(locked.name);
		}
		if (skillCollisions.length > 0) {
			throw new Error(`cannot attach plugin "${manifest.name}" to agent "${targetAgentId}": skill collision (${skillCollisions.sort().join(", ")}) already exists`);
		}

		// Detect MCP server name collisions against live config and raw agent.json.
		const agentJsonPath = path.join(agent.dir, "agent.json");
		const rawAgent = readRawJson(agentJsonPath);
		const rawMcp = isPlainObject(rawAgent.mcp) ? rawAgent.mcp : {};
		const mcpServerNames = Object.keys(mcp?.mcpServers ?? {}).sort();
		const mcpCollisions = mcpServerNames.filter((name) => Object.hasOwn(agent.mcp, name) || Object.hasOwn(rawMcp, name));
		if (mcpCollisions.length > 0) {
			throw new Error(`cannot attach plugin "${manifest.name}" to agent "${targetAgentId}": MCP server collision (${mcpCollisions.join(", ")}) already exists on agent "${targetAgentId}"`);
		}

		const requiredEnv = collectBundleRequiredEnv(validated);
		const requiredEnvSet = new Set(requiredEnv);
		const fileEnv = readEnvFile(path.join(cfg.home, ".env"));
		const presentEnv = new Set(Object.entries(fileEnv).filter(([, v]) => v !== "").map(([k]) => k));
		const skillNames = [...new Set([...skillTargets.map((s) => s.name), ...pendingLockedSkills.map((s) => s.name)])].sort();

		if (dryRun) {
			return {
				agentId: targetAgentId,
				plugin: manifest.name,
				...(manifest.version ? { version: manifest.version } : {}),
				...(manifest.description ? { description: manifest.description } : {}),
				skills: skillNames,
				...(lockedSkillSummaries.length ? { lockedSkills: lockedSkillSummaries } : {}),
				mcpServers: mcpServerNames,
				requiredEnv,
				missingEnv: requiredEnv.filter((k) => !presentEnv.has(k)),
				...(validated.warnings.length ? { warnings: validated.warnings } : {}),
				...(validated.ignoredComponents.length ? { ignoredComponents: validated.ignoredComponents } : {}),
				dryRun: true,
			};
		}

		// Save user-supplied secrets (strictly filtered to this plugin's requiredEnv).
		if (options.env) {
			const keptEnv: Record<string, string> = {};
			for (const [k, v] of Object.entries(options.env)) {
				if (!requiredEnvSet.has(k) || !ENV_NAME_RE.test(k) || typeof v !== "string") continue;
				if (/[\r\n]/.test(v)) throw new Error(`env variable "${k}" cannot contain a line break`);
				const trimmed = v.trim();
				if (!trimmed) continue;
				keptEnv[k] = trimmed;
			}
			const keptVals = Object.values(keptEnv);
			if (keptVals.length > 0) {
				for (const val of keptVals) {
					if (val.length >= 8 && !cfg.secrets.includes(val)) cfg.secrets.push(val);
				}
				options.onSecrets?.(keptVals);
				setEnv(cfg.home, keptEnv);
				for (const k of Object.keys(keptEnv)) presentEnv.add(k);
			}
		}
		const missingEnv = requiredEnv.filter((k) => !presentEnv.has(k));

		const copiedSkillDirs: string[] = [];
		const prevAgentJson = fs.readFileSync(agentJsonPath, "utf8");
		let agentJsonTouched = false;
		const pluginRoot = path.join(agent.dir, "plugins", manifest.name);
		const pluginData = path.join(cfg.dataDir, "plugins", targetAgentId, manifest.name);

		try {
			// Copy skills into agents/<id>/skills/<slug>/.
			if (skillTargets.length > 0) {
				fs.mkdirSync(targetSkillsRoot, { recursive: true, mode: 0o700 });
				const bundleReal = realish(bundleRoot);
				for (const sk of skillTargets) {
					copyTreeNoSymlinks(sk.srcDir, sk.dstDir, bundleReal);
					copiedSkillDirs.push(sk.dstDir);
				}
			}
			if (pendingLockedSkills.length > 0) {
				for (const dir of stageLockedSkills(pendingLockedSkills, targetSkillsRoot)) {
					copiedSkillDirs.push(dir);
				}
			}

			// Merge mcp.json servers into agent.json.
			let usesPluginRoot = false;
			let usesPluginData = false;
			const placeholderVars = {
				PINE_WORKSPACE: agent.workspace,
				PINE_HOME: cfg.home,
				PLUGIN_ROOT: pluginRoot,
				PLUGIN_DATA: pluginData,
			};
			const attachedMcp: Record<string, McpServerConfig> = {};
			for (const name of mcpServerNames) {
				const server = mcp!.mcpServers[name];
				const expanded = resolveMcpServerPlaceholders(server, placeholderVars, validated.mcpStrict === true, (kind) => {
					if (kind === "root") usesPluginRoot = true;
					if (kind === "data") usesPluginData = true;
				});
				attachedMcp[name] = makeMissingEnvSoft(expanded, presentEnv) as McpServerConfig;
			}
			if (usesPluginRoot) fs.mkdirSync(pluginRoot, { recursive: true, mode: 0o700 });
			if (usesPluginData) fs.mkdirSync(pluginData, { recursive: true, mode: 0o700 });

			if (mcpServerNames.length > 0) {
				editJson(agentJsonPath, (json) => {
					json.mcp = { ...(isPlainObject(json.mcp) ? json.mcp : {}), ...attachedMcp };
				});
				agentJsonTouched = true;
			}

			// Verify the updated agent passes Pine's configuration loader.
			const reloaded = reloadAgent(cfg, targetAgentId);
			cfg.agents[targetAgentId] = reloaded;

			// Record attached plugin provenance in <agentDir>/attached-plugins.json.
			const attachedPath = path.join(agent.dir, ATTACHED_PLUGINS_FILE);
			const existing = fs.existsSync(attachedPath) ? readRawJson(attachedPath) : {};
			const prevList = Array.isArray(existing.plugins) ? (existing.plugins as AttachedPluginRecord[]) : [];
			const detectedKind: BundleKind = validated.pineExtension ? "agent" : "plugin";
			const detectedCommit = options.provenance?.commit ?? tryGitHead(clonedDir ?? bundleRoot);
			const attachedAt = new Date().toISOString();
			const provenance: BundleProvenance = {
				...(options.provenance?.catalog ? { catalog: options.provenance.catalog } : {}),
				source: options.provenance?.source ?? source,
				plugin: options.provenance?.plugin ?? manifest.name,
				...(options.provenance?.version ?? manifest.version ? { version: options.provenance?.version ?? manifest.version } : {}),
				...(detectedCommit ? { commit: detectedCommit } : {}),
				importedAt: options.provenance?.importedAt ?? attachedAt,
				kind: options.provenance?.kind ?? detectedKind,
			};
			const record: AttachedPluginRecord = {
				plugin: manifest.name,
				...(manifest.version ? { version: manifest.version } : {}),
				...(manifest.description ? { description: manifest.description } : {}),
				skills: skillNames,
				mcpServers: mcpServerNames,
				requiredEnv,
				provenance,
				attachedAt,
			};
			writeAtomicJson(attachedPath, {
				plugins: [...prevList.filter((p) => p?.plugin !== manifest.name), record],
			});

			return {
				agentId: targetAgentId,
				plugin: manifest.name,
				...(manifest.version ? { version: manifest.version } : {}),
				...(manifest.description ? { description: manifest.description } : {}),
				skills: skillNames,
				...(lockedSkillSummaries.length ? { lockedSkills: lockedSkillSummaries } : {}),
				mcpServers: mcpServerNames,
				requiredEnv,
				missingEnv,
				...(validated.warnings.length ? { warnings: validated.warnings } : {}),
				...(validated.ignoredComponents.length ? { ignoredComponents: validated.ignoredComponents } : {}),
				dryRun: false,
			};
		} catch (e) {
			for (const dir of copiedSkillDirs) fs.rmSync(dir, { recursive: true, force: true });
			if (agentJsonTouched) fs.writeFileSync(agentJsonPath, prevAgentJson, { mode: 0o600 });
			throw e;
		}
	} finally {
		if (cleanupDir) {
			try {
				fs.rmSync(cleanupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			} catch {}
		}
	}
}
