import { type ChildProcess, execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net, { type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import tls from "node:tls";
import { promisify } from "node:util";
import { loginFits, type VaultUri } from "./browser-login.ts";
import { fetchToFile } from "./net.ts";
import { errText, type Logger } from "./util.ts";

/**
 * The owner's password vault, for logins an agent uses without seeing them (browser_login). Connected, unlocked
 * and locked by the owner alone (Settings > Vault, over the control API): no agent has a tool for it. Agents get
 * at the logins of the vaults, folders and collections the owner chose, one at a time, through a page.
 */

/** A login as pine speaks of it. The password is asked for by its id, when it goes into a page. */
export interface VaultLogin {
	id: string;
	name: string;
	username: string;
	uris: VaultUri[];
}

/** Where logins lie: a whole vault (the owner's personal one, or an organisation's), a folder, or a collection of an organisation (`of`). */
export interface VaultPlace {
	id: string;
	name: string;
	kind: "vault" | "folder" | "collection";
	of?: string;
	logins: number;
}

/** One kind of vault. A second one is a class more, and an entry in `PROVIDERS`. */
export interface VaultProvider {
	/** Why it cannot work on this computer, in words for the owner. */
	missing(): string | undefined;
	/** The version of its program, and a newer one there is. */
	version(): Promise<{ version: string; newer?: string }>;
	/** Installs the newer version. The vault is locked by it. */
	update(): Promise<void>;
	/** What connecting or unlocking has to download first, in bytes. */
	download(): number | undefined;
	connect(o: VaultConnect): Promise<void>;
	unlock(password: string): Promise<void>;
	lock(): void;
	/** Forgets the account on this computer. */
	forget(): Promise<void>;
	readonly open: boolean;
	sync(): Promise<void>;
	/** Its folders and the like, with how many logins an agent could use from each. */
	places(): Promise<VaultPlace[]>;
	/** The logins that lie in any of these places, each once. */
	logins(places: string[]): Promise<VaultLogin[]>;
	/** Only of a login that lies in one of them. */
	password(id: string, places: string[]): Promise<string>;
}

export interface VaultConnect {
	server: string;
	email: string;
	password: string;
	code?: string;
}

export interface VaultState {
	provider?: string;
	server?: string;
	email?: string;
	status: "none" | "locked" | "open";
	missing?: string;
	/** The version of the vault's own program, and a newer one the owner can update to. */
	version?: string;
	newer?: string;
	/** Bytes that connecting or unlocking downloads first: the vault's own program. */
	download?: number;
	/** While it is open: where its logins lie, and which of these places the owner opened to agents. */
	places?: Array<VaultPlace & { on: boolean }>;
	/** While it is open: what agents may ask for. */
	logins?: Array<Pick<VaultLogin, "name" | "username"> & { sites: string[] }>;
}

/** The vault wants the code of the second step. */
export class CodeNeeded extends Error {}

/**
 * Bitwarden's program, its open-source build as Bitwarden publishes it. pine downloads it itself, this version or a newer one the
 * owner updated to (`update`), and runs no other: one on the PATH could be replaced by an agent with a shell, and would be given the master password. To bring a newer
 * one, change the version, the sizes and the checksums together (the release lists them) and try it against a server.
 */
const BW = {
	version: "2026.11.2",
	builds: {
		"darwin-arm64": { name: "macos-arm64", bytes: 45645812, sha256: "477495a420fe11d8b04dae4738410488d32e4722d7b65eb5040a98e8dcd5f8e0" },
		"darwin-x64": { name: "macos", bytes: 47916660, sha256: "2297778036ae89b4f4c2e6e227a501c15a9683523e65f7299c6c60013e06a081" },
		"linux-arm64": { name: "linux-arm64", bytes: 48001504, sha256: "77edb199cba34305152e1d145704d44d64e175870c67872a054ab4e041e48ebb" },
		"linux-x64": { name: "linux", bytes: 49512112, sha256: "c03ed7f6612a39e9850b53db9154358e301679a162b06f31acd428be3fa6bd88" },
	} as Record<string, { name: string; bytes: number; sha256: string }>,
};

/** Whose signature a newer version has to carry on a Mac: Bitwarden Inc. Elsewhere there is none to check, and a newer version comes with pine. */
const SIGNED = 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "LTZ2PFU5D6"';
const RELEASES = "https://api.github.com/repos/bitwarden/clients/releases?per_page=100";
const LOOK_MS = 6 * 60 * 60_000;
const run = promisify(execFile);

/** Whether version a is newer than b. */
export const newerBw = (a: string, b: string): boolean => {
	const [x, y] = [a, b].map((v) => v.split(".").map(Number));
	const at = x.findIndex((n, i) => n !== y[i]);
	return at >= 0 && x[at] > y[at];
};

interface Build {
	version: string;
	bytes: number;
	sha256: string;
}

/** The newest version among GitHub's releases that has a build for this computer, with the size and checksum GitHub gives. */
export function newestBw(releases: unknown, name: string): Build | undefined {
	let best: Build | undefined;
	for (const rel of Array.isArray(releases) ? releases : []) {
		const version = /^cli-v(\d{4}\.\d{1,3}\.\d{1,3})$/.exec(String(rel?.tag_name))?.[1];
		if (!version || rel.draft || rel.prerelease || (best && !newerBw(version, best.version))) continue;
		const asset = (Array.isArray(rel.assets) ? rel.assets : []).find((a: any) => a?.name === `bw-oss-${name}-${version}.zip`);
		const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.digest))?.[1];
		if (sha256 && Number.isSafeInteger(asset.size) && asset.size < 150e6) best = { version, bytes: asset.size, sha256 };
	}
	return best;
}

const CALL_MS = 45_000;
const FRESH_MS = 5 * 60_000;

/**
 * Bitwarden and Vaultwarden, through Bitwarden's own program (`bw`), with a data folder of its own: a `bw` the owner
 * uses in a terminal is not touched. It runs as `bw serve` on one end of a socket pair, so there is no port and
 * no file another program could talk to, and it ends when this end closes. The master password goes through such a
 * pipe too: a command line or an environment can be read by every program of the account.
 */
export class Bitwarden implements VaultProvider {
	private child?: ChildProcess;
	private agent?: http.Agent;
	private synced = 0;
	private installing?: Promise<void>;
	private looked = 0;
	private found?: Build;
	private readonly dir: string;
	/** The program, which stays when the account is forgotten. */
	private readonly bin: string;
	private readonly log: Logger;

	constructor(dir: string, bin: string, log: Logger) {
		this.dir = dir;
		this.bin = bin;
		this.log = log;
	}

	/** The owner's own authority, for the server of the connected account (`ownAuthority`). */
	private get authority(): string {
		return path.join(this.dir, "authority.pem");
	}

	private get build(): { name: string; bytes: number; sha256: string } | undefined {
		return BW.builds[`${process.platform}-${process.arch}`];
	}

	/** The version the owner updated to, while it is newer than the one pine came with. */
	private get current(): string {
		try {
			const v = fs.readFileSync(path.join(this.bin, "current"), "utf8").trim();
			if (/^[\d.]+$/.test(v) && newerBw(v, BW.version) && fs.existsSync(path.join(this.bin, v, "bw"))) return v;
		} catch {}
		return BW.version;
	}

	private get program(): string {
		return path.join(this.bin, this.current, "bw");
	}

	missing(): string | undefined {
		return this.build ? undefined : process.platform === "win32" ? "The vault does not work on Windows yet." : "Bitwarden has no program for this kind of computer.";
	}

	download(): number | undefined {
		return fs.existsSync(this.program) ? undefined : this.build?.bytes;
	}

	private async look(): Promise<Build | undefined> {
		if (process.platform !== "darwin" || !this.build) return undefined;
		if (Date.now() - this.looked < LOOK_MS) return this.found;
		try {
			const res = await fetch(RELEASES, { headers: { accept: "application/vnd.github+json", "user-agent": "pine" }, signal: AbortSignal.timeout(10_000) });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			this.found = newestBw(await res.json(), this.build.name);
			this.looked = Date.now();
		} catch (e) {
			// Asked again the next time the page is opened, not at every look at it.
			this.looked = Date.now() - LOOK_MS + 5 * 60_000;
			this.log.warn("could not look for a newer version of Bitwarden's program", errText(e));
		}
		return this.found;
	}

	async version(): Promise<{ version: string; newer?: string }> {
		const version = this.current;
		const found = await this.look();
		return { version, ...(found && newerBw(found.version, version) ? { newer: found.version } : {}) };
	}

	update(): Promise<void> {
		return (this.installing ??= (async () => {
			const found = await this.look();
			if (!found || !newerBw(found.version, this.current)) throw new Error("There is no newer version.");
			await this.fetchProgram(found, true);
			this.lock();
			fs.writeFileSync(path.join(this.bin, "current"), found.version, { mode: 0o600 });
			this.tidy();
		})().finally(() => (this.installing = undefined)));
	}

	/** Downloads the program where it is not there yet, or pine brought a newer version. */
	private install(): Promise<void> {
		return (this.installing ??= (async () => {
			if (fs.existsSync(this.program)) return;
			if (!this.build) throw new Error(this.missing());
			await this.fetchProgram({ version: BW.version, ...this.build }, false);
			this.tidy();
		})().finally(() => (this.installing = undefined)));
	}

	private tidy(): void {
		const keep = [this.current, "current"];
		for (const old of fs.readdirSync(this.bin)) if (!keep.includes(old)) fs.rmSync(path.join(this.bin, old), { recursive: true, force: true });
	}

	/** `signed`: the checksum is not one pine came with, so Bitwarden's own signature has to vouch for the program. */
	private async fetchProgram({ version, bytes, sha256 }: Build, signed: boolean): Promise<void> {
		this.log.info(`downloading Bitwarden's program ${version}`);
		let got: Awaited<ReturnType<typeof fetchToFile>>;
		try {
			got = await fetchToFile({ url: `https://github.com/bitwarden/clients/releases/download/cli-v${version}/bw-oss-${this.build!.name}-${version}.zip`, trusted: new Set(), open: true, maxBytes: bytes, timeoutMs: 15 * 60_000 });
		} catch (e) {
			throw new Error(`Bitwarden's program could not be downloaded: ${errText(e)}. Try again.`);
		}
		const next = path.join(this.bin, `next-${process.pid}`);
		try {
			fs.rmSync(next, { recursive: true, force: true });
			fs.mkdirSync(next, { recursive: true, mode: 0o700 });
			// Into pine's own folder first: what is checked there is what is unpacked, and no other program changes it in between.
			const zip = path.join(next, "bw.zip");
			fs.copyFileSync(got.file, zip);
			const hash = crypto.createHash("sha256");
			await pipeline(fs.createReadStream(zip), hash);
			if (hash.digest("hex") !== sha256) throw new Error("The download of Bitwarden's program is not the file it should be. Nothing was installed.");
			await run("unzip", ["-q", zip, "bw", "-d", next]).catch((e) => {
				throw new Error(e?.code === "ENOENT" ? "The program unzip is needed to install Bitwarden's. Install it, then try again." : `Bitwarden's program could not be unpacked: ${errText(e)}`);
			});
			fs.rmSync(zip);
			const bw = path.join(next, "bw");
			fs.chmodSync(bw, 0o700);
			if (signed) {
				await run("/usr/bin/codesign", ["--verify", "--strict", `-R=${SIGNED}`, bw]).catch(() => {
					throw new Error("The new version is not signed by Bitwarden. Nothing was installed.");
				});
				// One that does not even start here must not take the place of one that works.
				const said = await run(bw, ["--version"], { env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME, BITWARDENCLI_APPDATA_DIR: path.join(next, "try") }, timeout: CALL_MS }).catch(() => undefined);
				if (!said?.stdout.includes(version)) throw new Error("The new version does not run on this computer. The old one stays.");
				fs.rmSync(path.join(next, "try"), { recursive: true, force: true });
			}
			fs.rmSync(path.join(this.bin, version), { recursive: true, force: true });
			fs.renameSync(next, path.join(this.bin, version));
		} finally {
			fs.rmSync(got.file, { force: true });
			fs.rmSync(next, { recursive: true, force: true });
		}
	}

	private spawn(args: string[], io: Array<"ignore" | "pipe">): ChildProcess {
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: process.env.HOME, BITWARDENCLI_APPDATA_DIR: this.dir, BW_NOINTERACTION: "true" };
		for (const k of ["NODE_EXTRA_CA_CERTS", "HTTPS_PROXY", "NO_PROXY"]) if (process.env[k]) env[k] = process.env[k];
		if (fs.existsSync(this.authority)) env.NODE_EXTRA_CA_CERTS = this.authority;
		return spawn(this.program, args, { env, cwd: this.dir, stdio: io });
	}

	/** One command, with a secret on a pipe of its own. */
	private run(args: string[], secret?: string): Promise<void> {
		return new Promise((resolve, reject) => {
			const p = this.spawn(secret === undefined ? args : [...args, "--passwordfile", "/dev/fd/3"], ["ignore", "ignore", "pipe", secret === undefined ? "ignore" : "pipe"]);
			let err = "";
			p.stderr!.on("data", (d) => (err = (err + d).slice(-4000)));
			const timer = setTimeout(() => p.kill("SIGKILL"), CALL_MS);
			p.on("error", reject);
			p.on("close", (code) => {
				clearTimeout(timer);
				if (code === 0) return resolve();
				reject(said(err));
			});
			if (secret !== undefined) {
				const pipe = p.stdio[3] as Socket;
				pipe.on("error", () => {});
				pipe.end(`${secret}\n`);
			}
		});
	}

	async connect(o: VaultConnect): Promise<void> {
		await this.install();
		await this.forget();
		try {
			const authority = await ownAuthority(o.server);
			if (authority) {
				fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
				fs.writeFileSync(this.authority, authority, { mode: 0o600 });
			}
			await this.run(["config", "server", o.server]);
			// `--raw` prints the session's key, which nobody reads: the vault is opened inside `bw serve`.
			await this.run(["login", o.email, "--raw", ...(o.code ? ["--method", "0", "--code", o.code] : [])], o.password);
			await this.unlock(o.password);
		} catch (e) {
			await this.forget();
			throw e;
		}
	}

	get open(): boolean {
		return this.agent !== undefined;
	}

	async unlock(password: string): Promise<void> {
		await this.install();
		this.lock();
		const p = this.spawn(["serve", "--hostname", "fd+connected://3"], ["ignore", "ignore", "pipe", "pipe"]);
		const socket = p.stdio[3] as Socket;
		const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
		(agent as any).createConnection = () => socket;
		let err = "";
		p.stderr!.on("data", (d) => (err = (err + d).slice(-4000)));
		socket.on("error", () => {});
		p.on("error", () => {});
		p.on("close", () => {
			if (this.child !== p) return;
			this.child = this.agent = undefined;
			this.log.warn("the vault's program ended; the vault is locked");
		});
		this.child = p;
		try {
			await this.call(agent, "POST", "/unlock", { password });
			await this.call(agent, "POST", "/sync");
		} catch (e) {
			if (this.child === p) this.lock();
			throw /decrypt|invalid master/i.test(errText(e)) ? new Error("The master password is not right.") : /not logged in/i.test(err) ? new Error("The vault signed this computer out. Disconnect it and connect it again.") : e;
		}
		if (this.child !== p) throw new Error("The vault was locked meanwhile.");
		this.agent = agent;
		this.synced = Date.now();
	}

	lock(): void {
		const p = this.child;
		this.child = this.agent = undefined;
		p?.stdio[3]?.destroy();
		p?.kill("SIGKILL");
	}

	async forget(): Promise<void> {
		this.lock();
		fs.rmSync(this.dir, { recursive: true, force: true });
	}

	private call(agent: http.Agent | undefined, method: string, at: string, body?: unknown): Promise<any> {
		if (!agent) return Promise.reject(new Error("the vault is locked"));
		return new Promise((resolve, reject) => {
			// The host `bw serve` takes for its own, whatever it listens on.
			const headers = { host: "localhost:8087", ...(body ? { "content-type": "application/json" } : {}) };
			const req = http.request({ agent, method, path: at, host: "localhost", headers, timeout: CALL_MS }, (res) => {
				let text = "";
				res.setEncoding("utf8").on("data", (d) => (text += d));
				res.on("end", () => {
					try {
						const m = JSON.parse(text);
						if (m.success) return resolve(m.data);
						reject(new Error(String(m.message ?? "the vault said no").split("\n")[0].slice(0, 300)));
					} catch {
						reject(new Error("the vault's program did not answer as expected"));
					}
				});
			});
			req.on("timeout", () => req.destroy(new Error("the vault did not answer")));
			req.on("error", reject);
			req.end(body && JSON.stringify(body));
		});
	}

	async sync(): Promise<void> {
		await this.call(this.agent, "POST", "/sync");
		this.synced = Date.now();
	}

	/** Every login an agent could be given. One that asks for the master password each time is the owner's to use. */
	private async items(): Promise<any[]> {
		// Not reached now: what was read last still counts.
		if (this.open && Date.now() - this.synced > FRESH_MS) await this.sync().catch((e) => this.log.warn("the vault could not be synced", errText(e)));
		return (await this.list("items")).filter((x: any) => x.type === 1 && x.reprompt !== 1 && !x.deletedDate && x.login?.password);
	}

	private async list(what: string): Promise<any[]> {
		return (await this.call(this.agent, "GET", `/list/object/${what}`)).data;
	}

	async places(): Promise<VaultPlace[]> {
		const items = await this.items();
		const orgs = new Map((await this.list("organizations")).map((o: any) => [o.id, String(o.name ?? "")]));
		// What Bitwarden's own apps call vaults: the personal one, and one for each organisation.
		const all: VaultPlace[] = [[PERSONAL, "My vault"], ...orgs].map(([id, name]) => ({ id, name, kind: "vault", logins: items.filter((x) => lies(x, [id])).length }));
		for (const f of await this.list("folders")) if (f.id) all.push({ id: f.id, name: String(f.name ?? ""), kind: "folder", logins: items.filter((x) => lies(x, [f.id])).length });
		for (const c of await this.list("collections")) all.push({ id: c.id, name: String(c.name ?? ""), kind: "collection", ...(orgs.get(c.organizationId) ? { of: orgs.get(c.organizationId) } : {}), logins: items.filter((x) => lies(x, [c.id])).length });
		return all;
	}

	async logins(places: string[]): Promise<VaultLogin[]> {
		return (await this.items()).filter((x) => lies(x, places)).map((x) => ({ id: x.id, name: String(x.name ?? ""), username: String(x.login.username ?? ""), uris: (x.login.uris ?? []).filter((u: any) => typeof u?.uri === "string").map((u: any) => ({ uri: u.uri, match: u.match })) }));
	}

	async password(id: string, places: string[]): Promise<string> {
		const item = (await this.items()).find((x) => x.id === id && lies(x, places));
		if (!item) throw new Error("the login is no longer in the vault");
		return String(item.login.password);
	}
}

/** The id of the personal vault, which has none in Bitwarden. */
const PERSONAL = "personal";
const lies = (item: any, places: string[]): boolean => places.includes(item.organizationId ?? PERSONAL) || places.includes(item.folderId) || (item.collectionIds ?? []).some((c: string) => places.includes(c));

/**
 * The authority behind a server's certificate where this Mac trusts it and Node, which `bw` runs on, does not know it: a
 * server of the owner's own, whose authority they put into their keychain. macOS decides, for this host; nothing is trusted
 * that it does not trust. Undefined: Node can check the server by itself, or macOS says no as well.
 */
export async function ownAuthority(server: string): Promise<string | undefined> {
	if (process.platform !== "darwin") return undefined;
	const { hostname, port } = new URL(server);
	const host = hostname.replace(/^\[|\]$/g, "");
	const chain = await new Promise<string[] | undefined>((resolve) => {
		const socket = tls.connect({ host, port: Number(port) || 443, ...(net.isIP(host) ? {} : { servername: host }), rejectUnauthorized: false, timeout: 10_000 }, () => {
			const pems: string[] = [];
			const seen = new Set<string>();
			for (let c = socket.getPeerCertificate(true); c?.raw && !seen.has(c.fingerprint256); c = c.issuerCertificate) (seen.add(c.fingerprint256), pems.push(new crypto.X509Certificate(c.raw).toString()));
			resolve(socket.authorized ? undefined : pems);
			socket.destroy();
		});
		socket.on("error", () => resolve(undefined));
		socket.on("timeout", () => (socket.destroy(), resolve(undefined)));
	});
	if (!chain?.length) return undefined;
	// Each has to have signed the one before it, up to one that signed itself: that one is what is handed on.
	const certs = chain.map((pem) => new crypto.X509Certificate(pem));
	if (!certs.every((c, i) => c.verify((certs[i + 1] ?? c).publicKey))) return undefined;
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-cert-"));
	try {
		const files = chain.map((pem, i) => {
			const file = path.join(dir, `${i}.pem`);
			fs.writeFileSync(file, pem);
			return file;
		});
		await run("/usr/bin/security", ["verify-cert", ...files.flatMap((f) => ["-c", f]), "-p", "ssl", "-n", host], { timeout: 15_000 });
		return chain.at(-1);
	} catch {
		return undefined;
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/** What `bw` complained about, in a line. It writes no secret there; what it does not need to say is left out. */
function said(err: string): Error {
	if (/two-?step|two.?factor|no provider selected|code is required/i.test(err)) return new CodeNeeded("This account has two-step login. Enter the code from your authenticator app.");
	if (/invalid totp/i.test(err)) return new Error("That code was not accepted. Enter the password and a new code.");
	if (/InsecureUrl/i.test(err)) return new Error("The server's address has to start with https://.");
	if (/username or password is incorrect|invalid_grant|invalid master/i.test(err)) return new Error("The email, the master password or the code is not right.");
	if (/self.signed|unable to verify|CERT_/i.test(err)) return new Error(process.platform === "darwin" ? "This Mac does not trust the server's certificate. If the server is yours, add its authority to Keychain Access and set it to Always Trust, then try again." : "The server's certificate is not one this computer trusts.");
	if (/ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|fetch failed/i.test(err)) return new Error("The server could not be reached. Check its address.");
	const line = err.split("\n").map((l) => l.trim()).find((l) => l && !/^at |Could not find d/.test(l));
	return new Error(line?.slice(0, 300) || "the vault's program ended without a word");
}

const PROVIDERS: Record<string, (dir: string, log: Logger) => VaultProvider> = { bitwarden: (dir, log) => new Bitwarden(path.join(dir, "bitwarden"), path.join(dir, "bw"), log) };

interface Kept {
	provider: string;
	server: string;
	email: string;
	/** The ids of the places the owner opened to agents. None at first. */
	places: string[];
}

/** The vault as the daemon has it: which one, whether it is open, and what fits a page. */
export class Vault {
	private kept?: Kept;
	private readonly provider: VaultProvider;
	private readonly file: string;

	constructor(dataDir: string, log: Logger, provider?: VaultProvider) {
		const dir = path.join(dataDir, "vault");
		this.file = path.join(dir, "vault.json");
		this.provider = provider ?? PROVIDERS.bitwarden(dir, log);
		try {
			const k = JSON.parse(fs.readFileSync(this.file, "utf8"));
			if ([k.server, k.email].every((x) => typeof x === "string") && PROVIDERS[k.provider]) this.kept = { provider: k.provider, server: k.server, email: k.email, places: Array.isArray(k.places) ? k.places.filter((x: unknown) => typeof x === "string") : [] };
		} catch {}
	}

	get connected(): boolean {
		return this.kept !== undefined;
	}

	get open(): boolean {
		return this.connected && this.provider.open;
	}

	async state(): Promise<VaultState> {
		const missing = this.provider.missing();
		const download = missing ? undefined : this.provider.download();
		const needs = { ...(missing ? { missing } : {}), ...(download ? { download } : this.kept && !missing ? await this.provider.version() : {}) };
		if (!this.kept) return { status: "none", ...needs };
		const { provider, server, email, places } = this.kept;
		const base = { provider, server, email, ...needs };
		if (!this.open) return { ...base, status: "locked" };
		const all = await this.provider.places();
		const logins = places.length ? await this.provider.logins(places) : [];
		return { ...base, status: "open", places: all.map((p) => ({ ...p, on: places.includes(p.id) })), logins: logins.map((l) => ({ name: l.name, username: l.username, sites: l.uris.map((u) => u.uri) })) };
	}

	private keep(kept: Kept): void {
		fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
		fs.writeFileSync(this.file, `${JSON.stringify(kept, null, "\t")}\n`, { mode: 0o600 });
		this.kept = kept;
	}

	/** Opens a vault, folder or collection to agents, or closes it. */
	async choose(id: unknown, on: unknown): Promise<void> {
		if (!this.kept) throw new Error("no vault is connected");
		const known = (await this.provider.places()).map((p) => p.id);
		if (typeof id !== "string" || !known.includes(id)) throw new Error("the vault has no such vault, folder or collection. Sync, then try again");
		const rest = this.kept.places.filter((p) => p !== id && known.includes(p));
		this.keep({ ...this.kept, places: on === true ? [...rest, id] : rest });
	}

	async connect(o: Partial<VaultConnect>): Promise<void> {
		const text = (v: unknown, what: string) => {
			if (typeof v !== "string" || !v.trim()) throw new Error(`${what} is missing`);
			return v.trim();
		};
		let server: URL;
		try {
			server = new URL(text(o.server, "the server's address"));
		} catch {
			throw new Error("The server's address is not one: write it like https://vault.example.com");
		}
		if (server.protocol !== "https:") throw new Error("The server's address has to start with https://.");
		const email = text(o.email, "the email");
		if (email.startsWith("-") || !email.includes("@")) throw new Error("The email is not one.");
		if (typeof o.password !== "string" || !o.password || /[\r\n]/.test(o.password)) throw new Error("the master password is missing");
		const code = typeof o.code === "string" ? o.code.replace(/\s/g, "") : "";
		if (code && !/^\d{6,8}$/.test(code)) throw new Error("The code is six digits from your authenticator app.");
		const address = server.href.replace(/\/+$/, "");
		this.kept = undefined;
		fs.rmSync(this.file, { force: true });
		await this.provider.connect({ server: address, email, password: o.password, ...(code ? { code } : {}) });
		this.keep({ provider: "bitwarden", server: address, email, places: [] });
	}

	async unlock(password: unknown): Promise<void> {
		if (!this.kept) throw new Error("no vault is connected");
		if (typeof password !== "string" || !password) throw new Error("the master password is missing");
		await this.provider.unlock(password);
	}

	lock(): void {
		this.provider.lock();
	}

	async disconnect(): Promise<void> {
		this.kept = undefined;
		fs.rmSync(this.file, { force: true });
		await this.provider.forget();
	}

	sync(): Promise<void> {
		return this.provider.sync();
	}

	update(): Promise<void> {
		return this.provider.update();
	}

	/** The login for a page, picked by its address and, where there are several, by what the agent named. */
	async pick(page: string, named?: string): Promise<VaultLogin> {
		if (!this.kept) throw new Error("no vault is connected. Your owner can connect one in Settings > Vault");
		if (!this.open) throw new Error("the vault is locked. Tell your owner to unlock it in Settings > Vault, then try again");
		if (!this.kept.places.length) throw new Error("your owner has not chosen yet which logins agents may use. Tell them to turn on a vault, folder or collection in Settings > Vault");
		const all = await this.provider.logins(this.kept.places);
		const here = all.filter((l) => loginFits(l.uris, page));
		const site = new URL(page).host;
		if (!here.length) throw new Error(`the vault has no login for ${site} that agents may use. Your owner chooses in Settings > Vault which vaults, folders and collections agents may use`);
		const said = here.map((l) => `${l.name} (${l.username || "no username"})`).join(", ");
		const fits = named ? here.filter((l) => l.name === named || l.username === named) : here;
		if (fits.length !== 1) throw new Error(`${fits.length ? "several logins fit" : `no login "${named}"`} for ${site}. Ask your owner which, and give its name or username as "login": ${said}`);
		return fits[0];
	}

	password(login: VaultLogin): Promise<string> {
		return this.provider.password(login.id, this.kept?.places ?? []);
	}
}
