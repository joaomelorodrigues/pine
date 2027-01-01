// Daemon-owned Remote Access service (`src/access/daemon.ts`, ADR 0014):
// Hosts the native WebRTC AccessHost (`pine-access-v2`), Bonjour nearby
// announcer, and persistent store (`<home>/data/access/access.json`, mode `0600`) inside the Pine
// daemon itself so mobile and web clients stay connected even when Pine Desktop is closed or on
// headless machines (macOS/Linux/Windows).
import fs from "node:fs";
import path from "node:path";
import type { PushService } from "../push.ts";
import type { Bus } from "../store.ts";
import { errText, type Logger } from "../util.ts";
import { type AccessControl, type AccessState, createAccessControl, OFFICIAL_SERVICE } from "./control.ts";
import { writeAtomic } from "./host.ts";
import { inProcessDaemonBackend } from "./native.ts";
import { createAnnouncer } from "./nearby.ts";
import { ACCESS_FILE, type AccessChange, type AccessPrefs, readAccessPrefs } from "./prefs.ts";
import { AccessStore, memoryVault } from "./store.ts";

export interface DaemonAccessOptions {
	dataDir: string;
	bus: Bus;
	push?: PushService;
	log: Logger;
	/** Loopback service line JSON (`{ base, token, mode, started, home, version }`) once HTTP is up. */
	daemon: () => Promise<string>;
}

function readPrefsFile(file: string): AccessPrefs {
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		return readAccessPrefs(raw);
	} catch {
		return readAccessPrefs({});
	}
}

/**
 * Daemon-owned Remote Access manager exposed to owner-only control-API routes (`/access/*`).
 * Never publishes secrets (`pairing.link`, `request.code`) onto `Bus` (Rule 1 / Rule 6): only
 * non-secret wake-up notifications (`access/changed`, `access/paired`, `access/asked`) are emitted
 * so owner UIs re-fetch `/access/state` over the authenticated control API.
 */
export class DaemonAccess {
	readonly folder: string;
	private readonly prefsFile: string;
	private readonly vaultFile: string;
	private readonly announcer = createAnnouncer();
	private readonly bus: Bus;
	private readonly push?: PushService;
	private readonly log: Logger;
	private readonly daemon: () => Promise<string>;
	private control: AccessControl;
	private prefsCache: AccessPrefs;
	private started = false;
	private stopped = false;

	constructor(opts: DaemonAccessOptions) {
		this.folder = path.join(opts.dataDir, "access");
		this.prefsFile = path.join(this.folder, "prefs.json");
		this.vaultFile = path.join(this.folder, ACCESS_FILE.plain);
		this.bus = opts.bus;
		this.push = opts.push;
		this.log = opts.log;
		this.daemon = opts.daemon;
		this.prefsCache = readPrefsFile(this.prefsFile);
		this.control = this.makeControl();
	}

	private makeControl(): AccessControl {
		return createAccessControl({
			folder: this.folder,
			plain: true,
			backend: inProcessDaemonBackend(this.bus, this.daemon),
			daemon: this.daemon,
			prefs: {
				read: () => this.prefsCache,
				write: (next) => {
					this.prefsCache = readAccessPrefs(next);
					writeAtomic(this.prefsFile, `${JSON.stringify(this.prefsCache, null, "\t")}\n`);
				},
			},
			loginItem: () => {
				// Desktop login-item registration is handled by the Electron client when open.
			},
			paired: (device) => {
				if (this.stopped) return;
				this.log.info(`paired device ${device.id.slice(0, 8)} (${device.name})`);
				this.bus.publish("access/paired", { id: device.id, name: device.name }, { source: "pine" });
			},
			asked: (req) => {
				if (this.stopped) return;
				// Never publish the 4-digit SAS code into the SQLite event log: UIs read it from GET /access/state.
				this.bus.publish("access/asked", { id: req.id, name: req.name, kind: req.kind ?? "code" }, { source: "pine" });
			},
			changed: (s: AccessState) => {
				if (this.stopped) return;
				if (s.enabled && s.machineId && s.service) {
					this.push?.setHost({ machineId: s.machineId, service: s.service });
				}
				this.bus.publish("access/changed", { enabled: s.enabled, status: s.status }, { source: "pine" });
			},
			announce: (what) => this.announcer.announce(what),
		});
	}

	async start(): Promise<void> {
		if (this.started || this.stopped) return;
		this.started = true;
		try {
			await this.control.start();
		} catch (e) {
			this.log.warn(`could not start remote access: ${errText(e)}`);
		}
	}

	async stop(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		this.announcer.stop();
		await this.control.stop().catch(() => {});
	}

	/** Active web service origin (owner's configured service, or `OFFICIAL_SERVICE`). */
	service(): string {
		return this.prefsCache.service ?? OFFICIAL_SERVICE;
	}

	state(): Promise<AccessState> {
		return this.control.state();
	}

	set(change: AccessChange): Promise<AccessState> {
		return this.control.set(change);
	}

	openPairing(): Promise<{ link: string; expires: string }> {
		return this.control.openPairing();
	}

	cancelPairing(): Promise<void> {
		return this.control.cancelPairing();
	}

	testPairing(service: string): Promise<{ link: string; expires: string } | undefined> {
		return this.control.testPairing(service);
	}

	answer(yes: boolean, id?: string, digits?: string): Promise<void> {
		return this.control.answer(yes, id, digits);
	}

	remove(id: string): Promise<boolean> {
		return this.control.remove(id);
	}

	/**
	 * Idempotent one-time migration from Electron's sealed `userData/access.bin` + `prefs.access`
	 * into `<home>/data/access/access.json` (`0600`). No-op if the daemon already owns an access
	 * vault so existing paired devices are never overwritten or forced to re-pair.
	 */
	async migrate(input: { prefs?: unknown; vaultJson?: string }): Promise<{ migrated: boolean; state: AccessState }> {
		if (fs.existsSync(this.vaultFile)) {
			return { migrated: false, state: await this.control.state() };
		}
		if (typeof input.vaultJson === "string" && input.vaultJson.trim()) {
			// Validate the vault JSON and its Ed25519 host key before persisting anything.
			const checkVault = memoryVault();
			checkVault.text = input.vaultJson;
			await AccessStore.open(checkVault);
			await this.control.stop();
			writeAtomic(this.vaultFile, input.vaultJson);
		} else {
			await this.control.stop();
		}
		if (input.prefs && typeof input.prefs === "object") {
			this.prefsCache = readAccessPrefs(input.prefs);
			writeAtomic(this.prefsFile, `${JSON.stringify(this.prefsCache, null, "\t")}\n`);
		}
		this.control = this.makeControl();
		if (this.started && !this.stopped) await this.control.start();
		this.log.info(`migrated remote access vault into ${this.folder}`);
		return { migrated: true, state: await this.control.state() };
	}
}
