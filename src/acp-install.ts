// Installing, removing and signing in to ACP programs (src/acp.ts): the owner's hand only, through
// `pine acp` and the control API. No tool of an agent's reaches anything here.
//
// What there is comes from the ACP Registry, read when the owner asks for the list and never by
// itself. pine offers the programs it knows (`OFFERED`). A program's archive is checked against the
// registry's sha256 before anything of it is unpacked, an npm package is installed with its scripts
// off, and either goes into `<home>/acp/<id>/<version>/`, which no agent writes. Nothing updates by
// itself: `pine acp add` again installs the registry's version of that moment.

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { type Agent, fetch, type Response } from "undici";
import { type AcpEntry, acpDir, cannotRun, harnessArgv, harnessEnv, harnessHome, ID, readAcp, Rpc, safeHarnessEnv, writeAcp } from "./acp.ts";
import type { PineConfig } from "./config.ts";
import { publicOnlyAgent } from "./net.ts";
import { helperArgv, isInside, realish } from "./security.ts";
import { errText } from "./util.ts";

export const REGISTRY = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/**
 * A version pine vouches for itself, for a program whose registry entry carries no checksum: where its
 * archives are and the sha256 each had when pine's authors downloaded it from the vendor.
 */
export interface Pin {
	version: string;
	cmd: string;
	args: string[];
	env?: Record<string, string>;
	/** By the registry's name of the system (`platformKey`). */
	archives: Record<string, { archive: string; sha256: string }>;
}

const cursorArchive = (system: string) => `https://downloads.cursor.com/lab/2026.12.23-045d656/${system}/agent-cli-package.tar.gz`;

/** Cursor's CLI. To move to a newer one: the registry's version, and `shasum -a 256` of each archive (docs/dev/acp.md). */
const CURSOR_PIN: Pin = {
	version: "2026.12.23",
	cmd: "./dist-package/cursor-agent",
	args: ["--trust", "acp"],
	// Its sign-in is kept in a file of its home (the sandbox has no Keychain), and it prints the page to open.
	env: { AGENT_CLI_CREDENTIAL_STORE: "file", NO_OPEN_BROWSER: "1" },
	archives: {
		"darwin-aarch64": { archive: cursorArchive("darwin/arm64"), sha256: "9bc6d9a99fe771015175a198dc2fd727d5d782ebc12cb1b4642ad3a2ec74189a" },
		"darwin-x86_64": { archive: cursorArchive("darwin/x64"), sha256: "0299749f699ec2ad2f72f269c205e071cbad51696e09e8e2012fdb716ca5a59a" },
		"linux-aarch64": { archive: cursorArchive("linux/arm64"), sha256: "9e4036633c7f34754a335156876a5bd257c97387e8f2de39277205ecbaaa004d" },
		"linux-x86_64": { archive: cursorArchive("linux/x64"), sha256: "a3e30342107d18925ec8f0caaddfdaea187ea05b7d8498259c34e3bbb5635094" },
	},
};

/**
 * The programs pine offers, by their id in the registry: their display name, whose they are, how
 * long each waits for a call of an MCP tool before it gives up on it (pine answers a call that
 * takes longer as still running, a little before), and default arguments when installed via
 * `--local`. Another program can be installed by its id with `--any`: the dialog then says that
 * pine knows nothing of it.
 */
export const OFFERED: Record<string, { name: string; vendor: string; toolPatienceSec: number; terminalLogin?: boolean; signInArgs?: string[]; pin?: Pin; localArgs?: (binName: string) => string[] }> = {
	"antigravity-acp": {
		name: "Google Antigravity",
		vendor: "Google",
		toolPatienceSec: 180,
		localArgs: (bin) => (/\.par$/i.test(bin) ? (process.platform === "linux" ? ["--uid="] : []) : ["acp", "--process-per-session", "--app-data-dir", "antigravity-acp"]),
	},
	gemini: { name: "Gemini CLI", vendor: "Google", toolPatienceSec: 300, localArgs: () => ["--acp"] },
	"claude-acp": { name: "Claude Agent", vendor: "Anthropic", toolPatienceSec: 300 },
	"codex-acp": { name: "Codex", vendor: "OpenAI", toolPatienceSec: 300 },
	opencode: { name: "OpenCode", vendor: "Anomaly", toolPatienceSec: 300, terminalLogin: true, localArgs: () => ["acp"] },
	cursor: { name: "Cursor", vendor: "Anysphere", toolPatienceSec: 60, signInArgs: ["login"], pin: CURSOR_PIN, localArgs: () => CURSOR_PIN.args },
};

export function offeredProgram(id: string) {
	return Object.hasOwn(OFFERED, id) ? OFFERED[id] : undefined;
}

export interface RegistryEntry {
	id: string;
	name: string;
	version: string;
	description?: string;
	website?: string;
	license_url?: string;
	distribution: {
		binary?: Record<string, { archive: string; cmd: string; args?: string[]; env?: Record<string, string>; sha256?: string }>;
		npx?: { package: string; args?: string[]; env?: Record<string, string> };
		uvx?: unknown;
	};
}

/** The registry's list. A test names a file of its own (`PINE_ACP_REGISTRY`, for tests only). */
export async function registry(): Promise<RegistryEntry[]> {
	const where = process.env.PINE_ACP_REGISTRY ?? REGISTRY;
	let text: string;
	if (/^https?:/.test(where)) {
		const res = await fetch(where, { signal: AbortSignal.timeout(20_000) });
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new Error(`the ACP Registry returned HTTP ${res.status}`);
		}
		text = await res.text();
	} else text = fs.readFileSync(where, "utf8");
	const json = JSON.parse(text);
	return (Array.isArray(json?.agents) ? json.agents : []).filter((a: any) => typeof a?.id === "string" && ID.test(a.id) && typeof a.version === "string" && a.distribution);
}

/** This computer as the registry names systems ("darwin-aarch64"). */
export function platformKey(): string {
	const os_ = process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux";
	const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
	return `${os_}-${arch}`;
}

export interface Available {
	id: string;
	name: string;
	version: string;
	description?: string;
	vendor?: string;
	terms?: string;
	/** The version installed now, if any. */
	installed?: string;
	/** Why it cannot be installed here, if it cannot. */
	cannot?: string;
}

/**
 * A registry entry as pine installs it. Where the registry gives no checksum for this system and pine
 * has one of its own (`Pin`), the pinned version takes the entry's place; the checksum is never left out.
 * An entry with a checksum keeps its version and archive, and still starts with the pin's arguments and environment.
 */
export function pinned(e: RegistryEntry, system = platformKey()): RegistryEntry {
	const pin = offeredProgram(e.id)?.pin;
	const at = pin && Object.hasOwn(pin.archives, system) ? pin.archives[system] : undefined;
	if (!pin || !at) return e;
	const listed = e.distribution.binary?.[system];
	if (listed?.sha256) {
		const args = listed.args ?? [];
		return { ...e, distribution: { binary: { [system]: { ...listed, args: [...pin.args.filter((a) => !args.includes(a)), ...args], env: { ...listed.env, ...pin.env } } } } };
	}
	return { ...e, version: pin.version, distribution: { binary: { [system]: { ...at, cmd: pin.cmd, args: pin.args, ...(pin.env ? { env: pin.env } : {}) } } } };
}

/** What the owner can install: the programs pine offers, as the registry has them now. */
export async function available(home: string, any = false): Promise<Available[]> {
	const installed = readAcp(home).harnesses;
	const why = cannotRun();
	return (await registry())
		.filter((e) => any || offeredProgram(e.id))
		.map((e) => pinned(e))
		.map((e) => ({
			id: e.id,
			name: e.name,
			version: e.version,
			description: e.description,
			vendor: offeredProgram(e.id)?.vendor,
			terms: e.license_url,
			installed: installed[e.id]?.version,
			cannot: why ?? howTo(e).cannot,
		}));
}

function howTo(e: RegistryEntry): { binary?: NonNullable<RegistryEntry["distribution"]["binary"]>[string]; npx?: RegistryEntry["distribution"]["npx"]; cannot?: string } {
	const binary = e.distribution.binary?.[platformKey()];
	if (binary) return binary.sha256 ? { binary } : { cannot: "the registry gives no checksum for its program on this system" };
	if (e.distribution.npx?.package) return { npx: e.distribution.npx };
	return { cannot: e.distribution.uvx ? "it is a Python package, which pine does not install yet" : `the registry has no program of it for ${platformKey()}` };
}

const run = promisify(execFile);

/**
 * How far an install is, for the owner's UIs (`GET /acp`, `pine acp add`): the step it is at and, while
 * it downloads, how many bytes of how many (`total` is missing when the server does not say).
 */
export interface AcpProgress {
	step: "download" | "unpack" | "npm" | "copy" | "ask";
	done?: number;
	total?: number;
}

/**
 * Install a program from the registry or a local binary (`opts.local`) into pine's home, replacing
 * an older version of it while preserving its `home/`. Returns its entry in acp.json; its models
 * and sign-in methods are asked of it afterwards (`AcpHost.probe`). Nothing here holds up the
 * daemon: a program can be hundreds of megabytes.
 */
export async function install(cfg: PineConfig, id: string, opts: { any?: boolean; scripts?: boolean; local?: string; args?: string[]; progress?: (p: AcpProgress) => void } = {}): Promise<AcpEntry> {
	const tell = opts.progress ?? (() => {});
	const why = cannotRun();
	if (why) throw new Error(`ACP programs cannot run here: ${why}.`);
	if (!ID.test(id)) throw new Error(`"${id}" is not a name for an ACP program (lowercase letters, digits and dashes).`);
	if (!opts.any && !offeredProgram(id)) throw new Error(`pine does not offer "${id}". Those it offers: ${Object.keys(OFFERED).join(", ")} (pine acp available).`);
	if (opts.local !== undefined) {
		if (opts.scripts) throw new Error("scripts cannot be used with a local binary.");
		return installLocal(cfg, id, opts.local, opts.args, tell);
	}
	if (opts.args !== undefined) throw new Error("extra arguments require a local binary.");
	const listed = (await registry()).find((a) => a.id === id);
	if (!listed) throw new Error(`the ACP Registry has no program "${id}"`);
	const e = pinned(listed);
	const how = howTo(e);
	if (how.cannot) throw new Error(`${e.name} cannot be installed here: ${how.cannot}.`);
	const root = path.join(acpDir(cfg.home), id);
	const dir = versionDir(root, e.version);
	const temp = makeStaging(cfg.home);
	try {
		const staged = path.join(temp, "program");
		fs.mkdirSync(staged);
		let command: string;
		let args: string[];
		let env: Record<string, string> | undefined;
		if (how.binary) {
			const b = how.binary;
			const file = path.join(temp, path.basename(new URL(b.archive).pathname) || "archive");
			const sum = await download(b.archive, file, tell);
			if (sum !== String(b.sha256).toLowerCase()) throw new Error(`the download of ${e.name} is not what ${e === listed ? "the registry" : "pine"} says (sha256 ${sum}, expected ${b.sha256}). Nothing was installed.`);
			tell({ step: "unpack" });
			await unpack(file, staged);
			const cmd = path.resolve(staged, b.cmd);
			if (!isInside(staged, cmd) || !fs.existsSync(cmd)) throw new Error(`${e.name}'s archive has no ${b.cmd}`);
			if (process.platform !== "win32") fs.chmodSync(cmd, fs.statSync(cmd).mode | 0o100);
			command = path.join(dir, path.relative(staged, cmd));
			args = b.args ?? [];
			env = b.env;
		} else {
			const n = how.npx!;
			const pkg = n.package;
			const name = registryPackage(pkg);
			tell({ step: "npm" });
			await run(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--prefix", staged, "--no-audit", "--no-fund", "--omit=dev", ...(opts.scripts ? [] : ["--ignore-scripts"]), pkg], { timeout: 600_000, maxBuffer: 16 << 20, shell: process.platform === "win32" });
			const meta = JSON.parse(fs.readFileSync(path.join(staged, "node_modules", name, "package.json"), "utf8"));
			const bins = typeof meta.bin === "string" ? { [name.split("/").pop()!]: meta.bin } : (meta.bin ?? {});
			const bin = bins[name.split("/").pop()!] ?? Object.values(bins)[0];
			if (typeof bin !== "string") throw new Error(`${pkg} names no program to run`);
			const main = path.resolve(staged, "node_modules", name, bin);
			if (!isInside(staged, main)) throw new Error(`${pkg} names a program outside itself`);
			command = process.execPath;
			args = [path.join(dir, path.relative(staged, main)), ...(n.args ?? [])];
			env = n.env;
		}
		return commitInstall(cfg, id, staged, dir, (before) => ({
			name: e.name,
			version: e.version,
			dir,
			command,
			args,
			...(env ? { env } : {}),
			toolPatienceSec: offeredProgram(id)?.toolPatienceSec ?? 180,
			...(before?.models ? { models: before.models } : {}),
			...(before?.auth ? { auth: before.auth } : {}),
		}));
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}

/**
 * Copy a local standalone executable into `<home>/acp/<id>/<version>/`, inspect its macOS code
 * signature when signed, hash it, probe its version behind a networkless sandbox, and record it
 * in `acp.json`. Rejects files inside pine's home or any agent workspace so agent-written files
 * never inherit an existing sign-in, and grants no sandbox access to the source folder.
 */
async function installLocal(cfg: PineConfig, id: string, source: string, explicitArgs: string[] | undefined, tell: (p: AcpProgress) => void): Promise<AcpEntry> {
	if (!source.trim() || !path.isAbsolute(source)) throw new Error("local must be an absolute path to the program binary.");
	let stat: fs.Stats;
	try {
		stat = fs.statSync(source);
	} catch (e: any) {
		if (e?.code === "ENOENT") throw new Error(`${source} does not exist.`);
		throw new Error(`cannot read ${source}: ${errText(e)}`);
	}
	if (stat.isDirectory()) throw new Error(`${source} is a directory; pass the executable binary itself.`);
	if (!stat.isFile()) throw new Error(`${source} is not a regular file.`);
	const real = fs.realpathSync(source);
	if (isInside(realish(cfg.home), real) || Object.values(cfg.agents).some((a) => isInside(realish(a.workspace), real))) {
		throw new Error(`${source} lies in pine's home or an agent workspace, where agents write. Copy it outside first.`);
	}
	if (process.platform !== "win32") {
		try {
			fs.accessSync(real, fs.constants.X_OK);
		} catch {
			throw new Error(`${source} is not executable (run chmod +x first).`);
		}
	}
	const temp = makeStaging(cfg.home);
	try {
		const staged = path.join(temp, "program");
		fs.mkdirSync(staged);
		const binName = path.basename(real);
		const stagedFile = path.join(staged, binName);
		tell({ step: "copy" });
		await fs.promises.copyFile(real, stagedFile);
		if (process.platform !== "win32") fs.chmodSync(stagedFile, 0o755);
		const sha256 = await hashFile(stagedFile);
		const signature = process.platform === "darwin" ? await inspectSignature(stagedFile, binName) : undefined;
		const version = (await probeLocalVersion(cfg, id, temp, staged, stagedFile)) ?? `local-${sha256.slice(0, 12)}`;
		const offered = offeredProgram(id);
		const args = explicitArgs !== undefined ? [...explicitArgs] : (offered?.localArgs?.(binName) ?? []);
		const dir = versionDir(path.join(acpDir(cfg.home), id), version);
		return commitInstall(cfg, id, staged, dir, (before) => ({
			name: before?.name ?? offered?.name ?? id,
			version,
			dir,
			command: path.join(dir, binName),
			args,
			...(offered?.pin?.env ? { env: offered.pin.env } : {}),
			sha256,
			local: { from: real, ...(signature ? { signature } : {}) },
			toolPatienceSec: offered?.toolPatienceSec ?? 180,
			...(before?.models ? { models: before.models } : {}),
			...(before?.auth ? { auth: before.auth } : {}),
		}));
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}

/** Stage inside `<home>/acp/` so the final `renameSync` stays on one filesystem (no EXDEV across tmpfs). */
function makeStaging(home: string): string {
	const dir = acpDir(home);
	fs.mkdirSync(dir, { recursive: true });
	return fs.mkdtempSync(path.join(dir, ".staging-"));
}

/** A package spec must be a name, not an option to npm or a path outside node_modules. */
export function registryPackage(pkg: string): string {
	const name = pkg.replace(/@[^@/]+$/, "");
	const parts = name.replace(/^@/, "").split("/");
	if (pkg.startsWith("-") || !/^(@[\w.-]+\/)?[\w.-]+(@[\w.+-]+)?$/.test(pkg) || parts.some((p) => p === "." || p.includes(".."))) throw new Error(`"${pkg}" is not an npm package name`);
	return name;
}

/** The install replaces this directory, so it must never alias the program's home or session notes. */
export function versionDir(root: string, version: string): string {
	const safe = version.replace(/[^\w.+-]/g, "_").replace(/\.+$/, "");
	const folder = !safe || /^(home|sessions\.json)$/i.test(safe) ? `v-${safe || "local"}` : safe;
	return path.join(root, folder);
}

/** Move a staged install into `dir`, write `acp.json`, then drop older sibling versions while keeping `home/`. */
function commitInstall(cfg: PineConfig, id: string, staged: string, dir: string, makeEntry: (before: AcpEntry | undefined) => AcpEntry): AcpEntry {
	const root = path.join(acpDir(cfg.home), id);
	// Only now does anything reach `<home>/acp/<id>/`, and the version before goes after acp.json points at the new one.
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(root, { recursive: true });
	fs.renameSync(staged, dir);
	fs.mkdirSync(harnessHome(cfg.home, id), { recursive: true, mode: 0o700 });
	const file = readAcp(cfg.home);
	const entry = makeEntry(file.harnesses[id]);
	file.harnesses[id] = entry;
	writeAcp(cfg.home, file);
	for (const old of fs.readdirSync(root)) if (old !== "home" && path.join(root, old) !== dir) fs.rmSync(path.join(root, old), { recursive: true, force: true });
	return entry;
}

async function hashFile(file: string): Promise<string> {
	const hash = crypto.createHash("sha256");
	for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

/**
 * macOS: verify a staged binary's code signature when signed, and return its signer label.
 * Unsigned local builds/scripts return `"unsigned"`; missing `codesign` returns `"unchecked"`;
 * a broken or tampered signature throws.
 */
async function inspectSignature(file: string, label: string): Promise<string> {
	try {
		await run("/usr/bin/codesign", ["--verify", "--strict", file], { timeout: 15_000, maxBuffer: 256 * 1024 });
	} catch (e: any) {
		if (e?.code === "ENOENT") return "unchecked";
		const stderr = String(e?.stderr ?? e?.message ?? "").trim();
		if (/code object is not signed at all/i.test(stderr)) return "unsigned";
		const detail = stderr.split("\n")[0]?.replace(/^[^:]+:\s*/, "") || errText(e);
		const bundleHint = /sealed resource|bundle/i.test(stderr) ? " (--local takes a single standalone executable, not one inside an app bundle)" : "";
		throw new Error(`the code signature of ${label} is invalid (${detail})${bundleHint}. Nothing was installed.`);
	}
	try {
		const { stderr } = await run("/usr/bin/codesign", ["-dv", "--verbose=2", file], { timeout: 15_000, maxBuffer: 256 * 1024 });
		const authority = stderr.match(/^Authority=(.+)$/m)?.[1]?.trim();
		const team = stderr.match(/^TeamIdentifier=(.+)$/m)?.[1]?.trim();
		if (authority) return team && team !== "not set" && !authority.includes(team) ? `${authority} (${team})` : authority;
		if (team && team !== "not set") return team;
		if (/^Signature=adhoc$/m.test(stderr)) return "ad-hoc";
		return "signed";
	} catch {
		return "signed";
	}
}

/** Run `<staged> --version` inside a networkless sandbox with a disposable home, returning a clean version token if it exits 0. */
async function probeLocalVersion(cfg: PineConfig, id: string, temp: string, staged: string, stagedFile: string): Promise<string | undefined> {
	const own = path.join(temp, "home");
	fs.mkdirSync(path.join(own, "tmp"), { recursive: true, mode: 0o700 });
	const realStaged = realish(staged);
	const realFile = realish(stagedFile);
	const realOwn = realish(own);
	const probeEntry: AcpEntry = { name: id, dir: realStaged, command: realFile };
	const jail = harnessArgv(cfg, id, probeEntry, { network: false, ownDir: realOwn });
	if (!jail.length) throw new Error("ACP programs cannot run outside pine's sandbox.");
	const argv = [...jail, realFile, "--version"];
	return await new Promise<string | undefined>((resolve) => {
		const child = spawn(argv[0], argv.slice(1), {
			cwd: realOwn,
			env: harnessEnv(realOwn, probeEntry),
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
		});
		let stdout = "";
		let stderr = "";
		let done = false;
		const finish = (v: string | undefined) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			resolve(v);
		};
		const killGroup = () => {
			if (process.platform !== "win32" && child.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
					return;
				} catch {}
			}
			try {
				child.kill("SIGKILL");
			} catch {}
		};
		const timer = setTimeout(() => {
			killGroup();
			finish(undefined);
		}, 3_000);
		timer.unref();
		child.stdout.on("data", (d) => {
			if (stdout.length < 4096) stdout += String(d);
		});
		child.stderr.on("data", (d) => {
			if (stderr.length < 4096) stderr += String(d);
		});
		child.on("error", () => finish(undefined));
		// Only parse on exit 0 so a crashing script's runtime banner (e.g. "Node.js v22.x") is never mistaken for the binary's version.
		child.on("close", (code) => finish(code === 0 ? (parseVersion(stdout) ?? parseVersion(stderr)) : undefined));
	});
}

function parseVersion(text: string): string | undefined {
	const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(0, 512);
	const m = clean.match(/\bv?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)\b/);
	return m?.[1]?.slice(0, 40);
}

async function fetchOk(url: string): Promise<{ res: Response; guard: Agent }> {
	let current = url;
	for (let hops = 0; hops <= 10; hops++) {
		const isLocalTest = Boolean(process.env.PINE_ACP_REGISTRY && /^http:\/\/127\.0\.0\.1:/.test(current));
		if (!/^https:\/\//.test(current) && !isLocalTest) throw new Error(`pine downloads programs over https only, not ${current}`);
		// Always pass an undici Agent into undici's fetch so the dispatcher path stays exercised on every Node version.
		const guard = publicOnlyAgent(600_000, isLocalTest);
		let res: Response;
		try {
			res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(600_000), dispatcher: guard });
		} catch (e) {
			guard.close().catch(() => {});
			const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : "";
			throw new Error(`the download of ${current} failed: ${errText(e)}${cause}`);
		}
		if (res.status >= 300 && res.status < 400) {
			res.body?.cancel().catch(() => {});
			guard.close().catch(() => {});
			const loc = res.headers.get("location");
			if (!loc) throw new Error(`the download of ${current} returned redirect ${res.status} without location`);
			current = new URL(loc, current).toString();
			continue;
		}
		if (!res.ok) {
			res.body?.cancel().catch(() => {});
			guard.close().catch(() => {});
			throw new Error(`the download of ${current} failed: HTTP ${res.status}`);
		}
		return { res, guard };
	}
	throw new Error(`the download of ${url} redirected too many times`);
}

/** The archive written to `file` as it comes, its sha256 worked out on the way, the bytes told as they come. */
async function download(url: string, file: string, tell: (p: AcpProgress) => void): Promise<string> {
	const { res, guard } = await fetchOk(url);
	const length = Number(res.headers.get("content-length"));
	const total = Number.isFinite(length) && length > 0 ? length : undefined;
	const hash = crypto.createHash("sha256");
	let done = 0;
	try {
		tell({ step: "download", done, total });
		// A failed file write must cancel the download, not leave it waiting for drain.
		await pipeline(res.body ?? [], async function* (chunks) {
			for await (const chunk of chunks) {
				hash.update(chunk);
				done += chunk.length;
				tell({ step: "download", done, total });
				yield chunk;
			}
		}, fs.createWriteStream(file));
	} finally {
		guard.destroy().catch(() => {});
	}
	return hash.digest("hex");
}

/** An archive unpacked by the system's own tools, which put nothing outside the folder. Then checked: no link that leads out. */
async function unpack(file: string, into: string): Promise<void> {
	const box = helperArgv([into]);
	const runBoxed = (cmd: string, args: string[]) => (box ? run(box[0], [...box.slice(1), cmd, ...args], { maxBuffer: 16 << 20 }) : run(cmd, args, { maxBuffer: 16 << 20 }));
	if (/\.zip$/i.test(file)) await runBoxed("unzip", ["-q", "-o", file, "-d", into]);
	else if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/i.test(file)) await runBoxed("tar", ["-xf", file, "-C", into, "--no-same-owner"]);
	else throw new Error(`pine cannot unpack ${path.basename(file)}`);
	const real = realish(into);
	const walk = (dir: string) => {
		for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
			const p = path.join(dir, d.name);
			if (d.isSymbolicLink() && !isInside(real, realish(p))) throw new Error(`the archive has a link that leads outside it (${d.name})`);
			if (d.isDirectory()) walk(p);
		}
	};
	walk(into);
}

/** The agents that run on a program, by the default or their own model. */
export function usersOf(cfg: PineConfig, id: string): string[] {
	const on = (ref: string | undefined) => ref?.startsWith(`acp-${id}/`) === true;
	const out = Object.values(cfg.agents)
		.filter((a) => on(a.model ?? cfg.defaults.model))
		.map((a) => a.id);
	for (const [what, ref] of [
		["the judge of goals", cfg.defaults.judge],
		["the checker of swarms", cfg.defaults.checker],
	] as const)
		if (on(ref)) out.push(what);
	return out;
}

/** Remove a program with its sign-in. Refused while an agent runs on it: choose another model for it first. */
export function remove(cfg: PineConfig, id: string): void {
	const file = readAcp(cfg.home);
	if (!file.harnesses[id]) throw new Error(`no ACP program "${id}" is installed`);
	const users = usersOf(cfg, id);
	if (users.length) throw new Error(`${users.join(", ")} ${users.length === 1 ? "runs" : "run"} on ${file.harnesses[id].name}. Choose another model there first.`);
	delete file.harnesses[id];
	writeAcp(cfg.home, file);
	fs.rmSync(path.join(acpDir(cfg.home), id), { recursive: true, force: true });
}

/**
 * Sign in, the program's own way, in the owner's terminal: a method of type `terminal` runs the
 * program with its arguments, any other is `authenticate` with the program started here. Both behind
 * the program's sandbox, with its home as HOME, so the sign-in stays there and the program finds it
 * when it works. pine reads none of it.
 */
export async function login(cfg: PineConfig, id: string, say: (line: string) => void, method?: string, io?: SignInIo): Promise<void> {
	const entry = readAcp(cfg.home).harnesses[id];
	if (!entry) throw new Error(`no ACP program "${id}" is installed (pine acp add ${id})`);
	const own = harnessHome(cfg.home, id);
	fs.mkdirSync(path.join(own, "tmp"), { recursive: true, mode: 0o700 });
	const env = harnessEnv(own, entry);
	// Behind the program's own sandbox, as when it works: what the sign-in keeps lands in its home, where it is read
	// then (a program that would use the macOS Keychain finds none there and keeps it in a file of its home).
	const jail = harnessArgv(cfg, id, entry);
	const inTerminal = (command: string[], extra: Record<string, string> = {}) =>
		new Promise<void>((resolve, reject) => {
			const argv = [...jail, ...command];
			const run = spawn(argv[0], argv.slice(1), { cwd: own, env: { ...env, ...extra }, stdio: io ? "pipe" : "inherit" });
			if (io) {
				run.stdout!.on("data", (d) => io.out(String(d)));
				run.stderr!.on("data", (d) => io.out(String(d)));
				run.stdin!.on("error", () => {});
				io.started({ write: (text) => run.stdin!.write(text), stop: () => run.kill() });
			}
			run.on("close", (code, sig) => (code === 0 ? resolve() : reject(new Error(sig ? "it was stopped" : `it ended with code ${code}`))));
			run.on("error", reject);
		});
	// A program that signs in by a command of its own and only says so over ACP (Cursor: "run agent login first").
	const signInArgs = offeredProgram(id)?.signInArgs;
	if (signInArgs) {
		say(`Signing in to ${entry.name}: ${entry.name} account`);
		try {
			await inTerminal([entry.command, ...signInArgs]);
		} catch (e) {
			throw new Error(`signing in to ${entry.name} failed: ${errText(e)}`);
		}
		return say("Signed in.");
	}
	// stdout is the protocol. A program that signs in itself over ACP (Antigravity) prints the page to sign in on to
	// stderr, and its own way to open a browser does not get out of its sandbox: for a UI that is read like a
	// terminal's output.
	const child = spawn(jail[0] ?? entry.command, [...jail.slice(1), ...(jail.length ? [entry.command] : []), ...(entry.args ?? [])], { cwd: own, env, stdio: ["pipe", "pipe", io ? "pipe" : "inherit"] });
	child.stderr?.on("data", (d) => io?.out(String(d)));
	const rpc = new Rpc(child.stdin!, child.stdout!, async (m) => {
		throw Object.assign(new Error(`pine offers no ${m} while signing in`), { code: -32601 });
	});
	child.on("error", (e) => rpc.close(e));
	child.stdin?.on("error", (e) => rpc.close(e));
	child.on("exit", () => rpc.close(new Error(`${entry.name} ended`)));
	try {
		const caps = await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true } }, clientInfo: { name: "pine", version: "0" } }, io?.signal);
		io?.signal?.throwIfAborted();
		const methods: any[] = Array.isArray(caps?.authMethods) ? caps.authMethods : [];
		if (!methods.length) return say(`${entry.name} asks for no sign-in of pine's: it signs in by itself, or uses one it has.`);
		const m = (method ? methods.find((x) => x.id === method) : undefined) ?? methods.find((x) => x.type === "terminal") ?? methods[0];
		say(`Signing in to ${entry.name}: ${m.name ?? m.id}${m.description ? ` (${m.description})` : ""}`);
		if (m.type === "terminal") {
			rpc.close(new Error("done"));
			child.kill();
			const args = Array.isArray(m.args) ? m.args.filter((a: unknown) => typeof a === "string") : [];
			const extra = safeHarnessEnv(m.env);
			await inTerminal([entry.command, ...(entry.args ?? []), ...args], extra);
		} else {
			io?.started({ write: () => false, stop: () => child.kill() });
			await rpc.request("authenticate", { methodId: m.id }, io?.signal);
		}
		say("Signed in.");
	} catch (e) {
		throw new Error(`signing in to ${entry.name} failed: ${errText(e)}`);
	} finally {
		rpc.close(new Error("done"));
		child.kill();
	}
}

/** A sign-in that pine runs for a UI instead of a terminal: what the program prints, and a way to type into it. */
export interface SignInIo {
	signal?: AbortSignal;
	out(text: string): void;
	started(proc: { write(text: string): unknown; stop(): void }): void;
}

/** Where a sign-in started from a UI is (`GET /acp`, `signIn`): the address to open, whether it waits for a code, how it ended. */
export interface AcpSignInState {
	step: "starting" | "waiting" | "terminal" | "done" | "failed";
	/** The sign-in method's name, as the program gives it. */
	method?: string;
	/** The first https address the program printed: the page to sign in on. Opened only by the owner's click. */
	url?: string;
	/** It says it waits for a code to be pasted back. */
	asks?: boolean;
	error?: string;
}

/**
 * The sign-ins the owner started in a UI (Settings), one per program: `login` with the program's output
 * read here instead of shown in a terminal. What it prints is kept here and never logged; only the address
 * and whether it asks for a code leave it. A code the owner pastes goes to the program and nowhere else.
 */
export class AcpSignIns {
	private now = new Map<string, SignInRun>();

	/** Start one; an old one of that program is stopped. `after` runs when it succeeded (ask the program again). */
	start(cfg: PineConfig, id: string, after: () => Promise<void>, method?: string): AcpSignInState {
		this.stop(id);
		const run: SignInRun = { state: { step: "starting" }, text: "", mark: 0, abort: new AbortController() };
		this.now.set(id, run);
		const ended = () => {
			run.proc = undefined;
			run.text = "";
			if (this.now.get(id) !== run) return;
			// Keep only the result for the UI, not the program's output.
			run.ended = setTimeout(() => this.now.delete(id), 10 * 60_000);
			run.ended.unref();
		};
		// Some programs (OpenCode) run an interactive picker that refuses to work without a real terminal.
		if (offeredProgram(id)?.terminalLogin && readAcp(cfg.home).harnesses[id]) {
			run.state.step = "terminal";
			ended();
			return run.state;
		}
		const io: SignInIo = {
			signal: run.abort.signal,
			out: (text) => {
				if (run.ended || run.abort.signal.aborted) return;
				const more = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
				const keep = Math.max(0, run.text.length + more.length - 8000);
				run.text = (run.text + more).slice(keep);
				run.mark = Math.max(0, run.mark - keep);
				const url = run.state.url ?? run.text.match(/https:\/\/[^\s"'<>]+/)?.[0];
				// Waiting for a code is what it printed since the last code it was given.
				run.state = { ...run.state, step: "waiting", ...(url && webAddress(url) ? { url } : {}), ...(/paste|enter (the |your )?code|code here/i.test(run.text.slice(run.mark)) ? { asks: true } : {}) };
			},
			started: (proc) => {
				run.proc = proc;
				if (run.state.step === "starting") run.state = { ...run.state, step: "waiting" };
			},
		};
		const say = (line: string) => {
			const m = line.match(/^Signing in to .*?: (.*?)(?: \(|$)/);
			if (m) run.state = { ...run.state, method: m[1] };
		};
		login(cfg, id, say, method, io)
			.then(() => {
				if (!run.abort.signal.aborted) return after();
			})
			.then(
				() => (run.state = { step: "done", method: run.state.method }),
				(e) => {
					if (/without an interactive terminal|interactive terminal|not a tty|requires a tty/i.test(run.text)) {
						run.state = { step: "terminal", method: run.state.method };
						return;
					}
					run.state = { step: "failed", method: run.state.method, error: errText(e).replace(/^signing in to [^:]*failed: /, "") };
				},
			)
			.finally(ended);
		return run.state;
	}

	/** A code the owner pasted, typed into the sign-in. False when none waits. */
	code(id: string, code: string): boolean {
		const run = this.now.get(id);
		if (!run?.proc || run.state.step !== "waiting") return false;
		run.proc.write(`${code.trim()}\n`);
		run.mark = run.text.length;
		run.state = { ...run.state, asks: false };
		return true;
	}

	stop(id: string): void {
		const run = this.now.get(id);
		run?.abort.abort();
		run?.proc?.stop();
		if (run?.ended) clearTimeout(run.ended);
		this.now.delete(id);
	}

	stopAll(): void {
		for (const id of [...this.now.keys()]) this.stop(id);
	}

	all(): Record<string, AcpSignInState> {
		return Object.fromEntries([...this.now].map(([id, r]) => [id, r.state]));
	}
}

interface SignInRun {
	state: AcpSignInState;
	abort: AbortController;
	/** What it printed (the end of it), never logged. */
	text: string;
	/** Where the text stood when the last code was typed in. */
	mark: number;
	proc?: { write(text: string): unknown; stop(): void };
	ended?: NodeJS.Timeout;
}

/** An https address and nothing else: what a sign-in page has to be before a UI offers it. */
function webAddress(url: string): boolean {
	try {
		return new URL(url).protocol === "https:";
	} catch {
		return false;
	}
}
