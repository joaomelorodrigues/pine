// Browser access as the app holds it: the owner's preferences (on or off, the meeting service's
// address, open at login), the file of the host key and the paired devices, the access host while
// it is on, the pairing that is open and the question to the owner, all read by the page as one
// state and changed by its calls. No Electron here, so that the tests drive it without a window:
// the app's main process hands it the keychain as the cipher, its notifications, the login item
// and the daemon of this computer.
import path from "node:path";
import {
	ACCESS_FILE,
	type AccessChange,
	type AccessDevice,
	type AccessPrefs,
	type AccessProblem,
	type AccessState,
	type PairingRequest,
	readAccessPrefs,
	serviceAddress,
} from "./prefs.ts";
import { type AccessHost, type AccessHostOptions, type Cipher, fileVault, type HostStatus, startAccessHost } from "./host.ts";
import type { NativeBackend } from "./native.ts";
import { createPairing, type Pairing, PAIRING_ID } from "./pairing.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import type { PeerPath } from "./peer.ts";
import { AccessStore, type Device } from "./store.ts";

export { type AccessChange, type AccessDevice, type AccessPrefs, type AccessProblem, type AccessState, readAccessPrefs, serviceAddress };

const computerWord = (platform: string): "Mac" | "computer" => (platform === "darwin" ? "Mac" : "computer");
export const OFFICIAL_SERVICE = "https://pine-main.drcmda.workers.dev";
function testServiceOf(text: string): string | undefined {
	const pr = /^https:\/\/pine-pr-([1-9][0-9]{0,6})\.drcmda\.workers\.dev$/.exec(text);
	if (pr || text === "https://pine-next.drcmda.workers.dev") return text;
	const local = /^http:\/\/(?:localhost|127\.0\.0\.1):([1-9][0-9]{0,4})$/.exec(text);
	if (local && Number(local[1]) <= 65535) return text;
	return undefined;
}

/**
 * What this computer announces on the local network (Bonjour, `_pine._tcp`): its machine id and the
 * meeting service a device joins it at. Nothing else: its name is told only over the connection.
 */
export interface Announcement {
	id: string;
	service: string;
	/** A random word that changes every few minutes (`NONCE_MS`): a codeless request names it, so only a device that hears the announcement can ask. */
	nonce: string;
}

/** How often the announcement's nonce changes while it is announced. The one before keeps working until the next change. */
export const NONCE_MS = 5 * 60_000;

/** The access host as the control drives it. `opened` is the stand-in's alone: it tells a stand-in phone the link. */
export type Host = AccessHost & { opened?(link: string): void };

export interface AccessControlOptions {
	/** The app's data folder: the file of browser access lies there. */
	folder: string;
	/** The keychain's encryption, or undefined where it cannot be used. Omit when `plain` is true (daemon mode, `0600` file). */
	cipher?: () => Cipher | undefined;
	/** When true (daemon mode), store `access.json` with mode `0600` directly without requiring an Electron keychain. */
	plain?: boolean;
	/** Optional custom native access backend (e.g. in-process `Bus` backend inside the Pine daemon). */
	backend?: NativeBackend;
	prefs: { read(): AccessPrefs; write(prefs: AccessPrefs): void };
	/** The address used when the owner named none (`OFFICIAL_SERVICE`). */
	official?: string;
	/** This computer's daemon, as the app's own window gets it: `pine service`'s line. */
	daemon: () => Promise<string>;
	/** Sets or clears the app's login item. */
	loginItem: (open: boolean) => void;
	/** A device was added (the app's notification). Not called for a device that connects again. */
	paired: (device: Device) => void;
	/** The state changed. */
	changed: (state: AccessState) => void;
	/** The name a paired browser stores for this computer. */
	computerName?: () => string;
	/** Starts the access host (`startAccessHost`; a test's stand-in). */
	start?: (options: AccessHostOptions) => Promise<Host>;
	/** Announces this computer on the local network, or with none stops (the app's Bonjour). Called when what is announced changes. */
	announce?: (what: Announcement | undefined) => void;
	/** How often the nonce changes (`NONCE_MS`; a test's own). */
	nonceMs?: number;
	/** The owner is asked about a device (the app's notification while it is in the background). */
	asked?: (request: PairingRequest) => void;
	/** How long after an unused test pairing ended the test host closes (`TEST_RETURN_MS`; a test's own). */
	testReturnMs?: number;
}

/** Whether the digits the owner typed are the question's: compared in constant time, as digests of one length. */
function sameDigits(typed: unknown, code: string): boolean {
	if (typeof typed !== "string") return false;
	const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();
	return timingSafeEqual(digest(typed.trim()), digest(code));
}

/** The wait before an unused test host closes after its pairing ended without pairing: time for the browser to hear the refusal. */
export const TEST_RETURN_MS = 2000;

export interface AccessControl {
	state(): Promise<AccessState>;
	set(change: AccessChange): Promise<AccessState>;
	/** Opens a pairing (closing the one that was open): the link, and when it stops working. */
	openPairing(): Promise<{ link: string; expires: string }>;
	cancelPairing(): Promise<void>;
	/**
	 * `pine://pair` named a web client's address (`service`). When it is a test service, "Test
	 * services" is on and it is not the owner's own service, a secondary host waits there beside the
	 * owner's host and opens a pairing: its link and when it stops working. Once paired (or used by a
	 * paired device), the secondary host stays up so the preview browser keeps working and can
	 * reconnect, while the owner's service never changed; turning Test services off (or stopping
	 * browser access) closes it. If the pairing ends without pairing and no device used it, the
	 * secondary host closes. Otherwise none: the address is not used, and the pairing goes as for
	 * `pine://pair` alone.
	 */
	testPairing(service: string): Promise<{ link: string; expires: string } | undefined>;
	/**
	 * The owner's answer to the question about a device. At a test service a yes needs `digits`, the
	 * four digits the owner typed from the device's screen, equal to the question's.
	 */
	answer(yes: boolean, id?: string, digits?: string): Promise<void>;
	remove(id: string): Promise<boolean>;
	/** At the app's start: the host starts when browser access was left on. */
	start(): Promise<void>;
	/** At the app's end: the host stops. */
	stop(): Promise<void>;
}

// The page shows these as they are: they name this computer as the page does ("this Mac" on macOS).
const COMPUTER = computerWord(process.platform);
const NO_KEYCHAIN = `Remote access cannot be turned on. It keeps this ${COMPUTER}'s key encrypted with the keychain, and the keychain cannot be used here.`;
const NO_ADDRESS = "Remote access needs a connection service address. Enter the address of your Pine web deployment.";
const REPLACED = `Another copy of Pine with this ${COMPUTER}'s key is now waiting at the service, so this one stopped. Turn remote connections off and on again to wait here instead.`;

export function createAccessControl(options: AccessControlOptions): AccessControl {
	const official = options.official ?? OFFICIAL_SERVICE;
	const plain = options.plain === true;
	const file = path.join(options.folder, plain ? ACCESS_FILE.plain : ACCESS_FILE.sealed);
	const startHost = options.start ?? startAccessHost;
	const getCipher = (): Cipher | undefined => (plain ? undefined : options.cipher?.());

	let host: Host | undefined;
	let pairing: Pairing | undefined;
	/** Secondary host at a preview test service: runs beside `host`, shares `host.store`, never announces on the network. */
	let testHost: Host | undefined;
	let testPairingObj: Pairing | undefined;
	let asking: { request: PairingRequest; resolve: (yes: boolean) => void; atTest: boolean } | undefined;
	let failure: AccessProblem | undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	/** The end of a suspension of visibility, when the announcement comes back. */
	let pauseEnd: ReturnType<typeof setTimeout> | undefined;
	/** The nonce's change, every `NONCE_MS` while the host runs: each one is announced anew. */
	let rotation: ReturnType<typeof setInterval> | undefined;
	/** What is announced now, as a key: announced again only when it changes. */
	let announced = "";
	/** The test service `testHost` waits at. */
	let testAt: string | undefined;
	/** A test pairing is currently open or waiting for the owner's answer on `testHost`. */
	let testPairingOpen = false;
	/** At least one device was paired or connected on `testHost`, so it stays up until Test services is turned off. */
	let testActive = false;
	/** Closes an unused `testHost` shortly after a failed/refused/cancelled pairing. */
	let testReturn: ReturnType<typeof setTimeout> | undefined;
	/** Starting and stopping the host, one after the other. */
	let queue: Promise<unknown> = Promise.resolve();
	const serial = <T>(work: () => Promise<T>): Promise<T> => {
		const next = queue.then(work, work);
		queue = next.catch(() => {});
		return next;
	};

	let scheduled = false;
	// The state is read asynchronously: a read that started earlier can end later, and the page would
	// be told a state that has passed ("cannot reach the service" after "waiting"). Only the newest read is sent.
	let newest = 0;
	const emit = () => {
		if (scheduled) return;
		scheduled = true;
		setImmediate(() => {
			scheduled = false;
			announce();
			const mine = ++newest;
			void state().then((s) => {
				if (mine === newest) options.changed(s);
			}, () => {});
		});
	};

	const visibleOf = (prefs: AccessPrefs) => prefs.visible !== false;

	/** Announced while the host waits at the service, browser access and visibility are on, and no suspension holds. */
	function announce(): void {
		const prefs = options.prefs.read();
		let what: Announcement | undefined;
		if (host && prefs.enabled && visibleOf(prefs) && host.status() === "waiting" && !pairing?.suspendedUntil()) what = { id: host.store.machineId(), service: serviceOf(prefs), nonce: pairing!.nearbyNonce() };
		const key = what ? `${what.id} ${what.service} ${what.nonce}` : "";
		if (key === announced) return;
		announced = key;
		try {
			options.announce?.(what);
		} catch {
			// The network's announcement is a convenience: the code and the link work without it.
		}
	}

	const serviceOf = (prefs: AccessPrefs) => prefs.service ?? official;

	/** What keeps browser access from being turned on, whatever the owner chose. */
	const blocked = (prefs: AccessPrefs): AccessProblem | undefined => {
		if (!plain && !getCipher()) return { kind: "keychain", message: NO_KEYCHAIN };
		if (!serviceOf(prefs)) return { kind: "address", message: NO_ADDRESS };
		return undefined;
	};

	/** The kept devices while no host runs: read from the file when there is one; none is made. */
	async function kept(): Promise<AccessStore | undefined> {
		const cipher = getCipher();
		if (!plain && !cipher) return undefined;
		const vault = fileVault(file, cipher);
		// Read and decrypted once: the store opens on what was read, and still saves to the file.
		const text = await vault.load();
		if (text === undefined) return undefined;
		return AccessStore.open({ load: async () => text, save: (next) => vault.save(next) });
	}

	async function state(): Promise<AccessState> {
		const prefs = options.prefs.read();
		let devices: Device[] = [];
		try {
			const store = host ? host.store : await kept();
			devices = store?.devices() ?? [];
		} catch {
			// a file that cannot be read shows no devices; starting the host says why
		}
		const live = new Map<string, PeerPath | undefined>();
		for (const c of host?.connected() ?? []) live.set(c.id, c.path);
		for (const c of testHost?.connected() ?? []) live.set(c.id, c.path);
		const status = host?.status();
		const problem = blocked(prefs) ?? (status === "replaced" ? { kind: "replaced" as const, message: REPLACED } : failure);
		const testOpened = testPairingObj?.current();
		const opened = testOpened ?? pairing?.current();
		const paused = pairing?.suspendedUntil();
		const atTest = Boolean(testOpened || testPairingOpen || asking?.atTest);
		return {
			enabled: prefs.enabled,
			visible: visibleOf(prefs),
			...(paused ? { paused: paused.toISOString() } : {}),
			service: serviceOf(prefs),
			openAtLogin: prefs.openAtLogin,
			status: !host ? "off" : status === "waiting" ? "waiting" : "unreachable",
			...(host ? { machineId: host.machineId } : {}),
			devices: devices.map((d) => ({ id: d.id, name: d.name, paired: d.paired, ...(d.seen ? { seen: d.seen } : {}), ...(live.has(d.id) ? { connected: { path: live.get(d.id) } } : {}) })),
			...(opened ? { pairing: { link: opened.link, expires: opened.expires.toISOString() } } : {}),
			...(asking ? { request: { ...asking.request } } : {}),
			...(problem ? { problem } : {}),
			...(prefs.testServices ? { testServices: true } : {}),
			...(atTest && testAt ? { testService: testAt } : {}),
		};
	}

	/** The owner is asked about a device: the question stands until answered or withdrawn. */
	const makeAsk = (atTest: boolean) => (request: PairingRequest, signal: AbortSignal) =>
		new Promise<boolean>((resolve) => {
			if (asking || signal.aborted) return resolve(false);
			// Asked from a test service: Allow needs the digits typed.
			const mine = { request: { id: request.id, name: request.name, code: request.code, ...(request.kind ? { kind: request.kind } : {}) }, resolve, atTest };
			asking = mine;
			options.asked?.({ ...mine.request });
			signal.addEventListener(
				"abort",
				() => {
					if (asking === mine) asking = undefined;
					resolve(false);
					emit();
				},
				{ once: true },
			);
			emit();
		});

	async function up(prefs: AccessPrefs): Promise<void> {
		if (host || !prefs.enabled || blocked(prefs)) return;
		failure = undefined;
		try {
			host = await startHost({
				service: serviceOf(prefs),
				vault: fileVault(file, getCipher()),
				daemon: options.daemon,
				...(options.backend ? { backend: options.backend } : {}),
				pairing: ({ store, service, cut }) =>
					(pairing = createPairing({
						store,
						service,
						cut,
						ask: makeAsk(false),
						computerName: options.computerName,
						// Read at each request: turning visibility off shuts the door at once, whatever was announced.
						nearby: () => {
							const now = options.prefs.read();
							return now.enabled && visibleOf(now);
						},
						suspended: (until) => {
							clearTimeout(pauseEnd);
							// The announcement comes back by itself when the hour is over.
							pauseEnd = setTimeout(emit, Math.max(0, until.getTime() - Date.now()) + 50);
							emit();
						},
						paired: (device) => {
							options.paired(device);
							emit();
						},
					})).handler,
				onStatus: (_status: HostStatus) => emit(),
				report: () => emit(),
			});
			clearInterval(rotation);
			rotation = setInterval(() => {
				pairing?.rotateNearbyNonce();
				emit();
			}, options.nonceMs ?? NONCE_MS);
		} catch (e) {
			failure = { kind: "failed", message: `Browser access could not start: ${e instanceof Error ? e.message : String(e)}` };
		}
		emit();
	}

	/** Starts a secondary host at a preview test service, sharing `host.store`. */
	async function upTest(address: string): Promise<void> {
		if (!host) return;
		let created: Host;
		try {
			created = await startHost({
				service: address,
				store: host.store,
				daemon: options.daemon,
				...(options.backend ? { backend: options.backend } : {}),
				pairing: ({ store, service, cut }) =>
					(testPairingObj = createPairing({
						store,
						service,
						cut,
						ask: makeAsk(true),
						computerName: options.computerName,
						// Never accept codeless nearby requests on a test service.
						nearby: () => false,
						paired: (device) => {
							testActive = true;
							options.paired(device);
							emit();
						},
						// If the test pairing succeeded, keep the test host running so the preview browser
						// stays connected and can reconnect. Otherwise, if no device used it, close it.
						ended: (why) => {
							testPairingOpen = false;
							if (why === "paired") {
								testActive = true;
								clearTimeout(testReturn);
								testReturn = undefined;
							} else if (!testActive && testHost) {
								clearTimeout(testReturn);
								testReturn = setTimeout(() => void stopTest(), options.testReturnMs ?? TEST_RETURN_MS);
							}
							emit();
						},
					})).handler,
				onStatus: () => emit(),
				report: (event) => {
					// A paired device connected on the test service: keep the test host alive.
					if (event.kind === "connected" && !event.id.startsWith(PAIRING_ID)) testActive = true;
					emit();
				},
			});
		} catch (e) {
			testPairingObj = undefined;
			throw e;
		}
		testHost = created;
		testAt = address;
		emit();
	}

	/** Closes the secondary test host without touching the owner's primary host. */
	async function downTest(): Promise<void> {
		clearTimeout(testReturn);
		testReturn = undefined;
		testPairingOpen = false;
		testActive = false;
		const wasPairing = testPairingObj;
		testPairingObj = undefined;
		const was = testHost;
		testHost = undefined;
		testAt = undefined;
		wasPairing?.cancel();
		if (asking?.atTest) asking = undefined;
		await was?.stop();
		emit();
	}

	/** Closes an unused test host once its pairing ended without pairing. */
	const stopTest = () =>
		serial(async () => {
			clearTimeout(testReturn);
			testReturn = undefined;
			if (!testHost || testActive || testPairingOpen) return;
			await downTest();
		});

	async function down(): Promise<void> {
		clearInterval(rotation);
		clearTimeout(expiry);
		clearTimeout(pauseEnd);
		pairing?.cancel();
		pairing = undefined;
		if (asking && !asking.atTest) asking = undefined;
		const was = host;
		host = undefined;
		await was?.stop();
		emit();
	}

	/** Opens a pairing on `target` (`host` or `testHost`). */
	async function openOn(target: Host | undefined, targetPairing: Pairing | undefined): Promise<{ link: string; expires: string }> {
		if (!target || !targetPairing) throw new Error("Turn browser access on first.");
		const opened = targetPairing.open();
		clearTimeout(expiry);
		// The page is told when the code stops working.
		expiry = setTimeout(emit, Math.max(0, opened.expires.getTime() - Date.now()) + 50);
		target.opened?.(opened.link);
		emit();
		return { link: opened.link, expires: opened.expires.toISOString() };
	}

	return {
		state,
		async set(change) {
			await serial(async () => {
				const prefs = { ...options.prefs.read() };
				if (change.service !== undefined) prefs.service = String(change.service).trim() ? serviceAddress(String(change.service)) : undefined;
				if (typeof change.enabled === "boolean") prefs.enabled = change.enabled;
				if (typeof change.visible === "boolean") {
					if (change.visible) delete prefs.visible;
					else prefs.visible = false;
				}
				if (typeof change.testServices === "boolean") {
					if (change.testServices) prefs.testServices = true;
					else delete prefs.testServices;
				}
				if (prefs.enabled && change.enabled === true) {
					const problem = blocked(prefs);
					if (problem) throw new Error(problem.message);
				}
				const moved = serviceOf(prefs) !== serviceOf(options.prefs.read());
				// Set every time it is asked: the owner may have taken the item out in the system's settings.
				if (typeof change.openAtLogin === "boolean") {
					options.loginItem(change.openAtLogin);
					prefs.openAtLogin = change.openAtLogin;
				}
				// Off, another service or no more test services: any secondary test host is stopped.
				const leaveTest = !prefs.enabled || moved || !prefs.testServices;
				options.prefs.write(prefs);
				// Turned on by the owner: a suspension after refusals ends now.
				if (change.visible === true) {
					pairing?.resume();
					clearTimeout(pauseEnd);
				}
				if (leaveTest && testHost) await downTest();
				if (host && (!prefs.enabled || moved)) await down();
				await up(prefs);
			});
			emit();
			return state();
		},
		async openPairing() {
			// Add a device is the owner's own service's: an open test pairing gives way to it (an already-active test host stays up).
			return serial(async () => {
				if (testPairingObj) {
					testPairingObj.cancel();
					testPairingOpen = false;
					if (!testActive) await downTest();
				}
				return openOn(host, pairing);
			});
		},
		async testPairing(service) {
			const address = testServiceOf(service);
			return serial(async () => {
				const prefs = options.prefs.read();
				if (!prefs.testServices || !address || address === serviceOf(prefs) || !host || testPairingOpen || asking) return undefined;
				pairing?.cancel();
				clearTimeout(testReturn);
				testReturn = undefined;
				if (testHost && testAt !== address) await downTest();
				if (!testHost) await upTest(address);
				if (!testHost || !testPairingObj) return undefined;
				testPairingOpen = true;
				try {
					return await openOn(testHost, testPairingObj);
				} catch (e) {
					testPairingOpen = false;
					if (!testActive) await downTest();
					throw e;
				}
			});
		},
		cancelPairing: () =>
			serial(async () => {
				clearTimeout(expiry);
				pairing?.cancel();
				testPairingObj?.cancel();
				emit();
			}),
		async answer(yes, id, digits) {
			const now = asking;
			if (!now) throw new Error("No device is waiting for an answer now.");
			// The answer is to the question the owner saw: never to another one that took its place meanwhile.
			if (id !== now.request.id) throw new Error("That device is no longer the one asking. Check the question again.");
			// At a test service the owner types the device's digits: a yes without them, or with others, allows nothing, and the question stands.
			if (yes === true && now.atTest && !sameDigits(digits, now.request.code)) throw new Error("Type the four digits the device shows to allow it.");
			asking = undefined;
			now.resolve(yes === true);
			emit();
		},
		async remove(id) {
			return serial(async () => {
				let removed: boolean;
				if (host) removed = await host.remove(id);
				else removed = (await (await kept())?.remove(id)) ?? false;
				testHost?.server.cut(id);
				emit();
				return removed;
			});
		},
		start: () => serial(() => up(options.prefs.read())),
		stop: () =>
			serial(async () => {
				await downTest();
				await down();
			}),
	};
}
