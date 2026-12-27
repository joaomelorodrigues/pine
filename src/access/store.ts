// What the access server keeps: this computer's Ed25519 host key and the devices that were paired with it.
// It is one JSON text handed to a vault the caller gives: the app's vault encrypts it with the
// system's keychain and writes it into the app's own data folder; a test's keeps it in memory.
// No Electron here, so that it runs under plain Node.
import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject, randomBytes, sign as cryptoSign } from "node:crypto";

/** Where the kept text lies. Encryption is the vault's business. */
export interface Vault {
	load(): Promise<string | undefined>;
	save(text: string): Promise<void>;
}

/** A vault in memory, for tests and for the web client's smoke. */
export function memoryVault(): Vault & { text?: string } {
	const vault: Vault & { text?: string } = {
		load: async () => vault.text,
		save: async (text) => void (vault.text = text),
	};
	return vault;
}

/** A device that was paired: its key, the name it gave (plain text), and when. */
export interface Device {
	/** The SHA-256 of its public key blob in base64url: the same form as a machine id. */
	id: string;
	/** Its SSH public key blob, in base64. */
	key: string;
	name: string;
	/** When it was paired, as an ISO date. */
	paired: string;
	/** When it was last connected, as an ISO date. */
	seen?: string;
}

interface Kept {
	/** The host key, OpenSSH private key format. */
	hostKey: string;
	devices: Device[];
	/** The password of the owner's relay server: kept here, encrypted with the host key, and never in the app's preferences. */
	relayPassword?: string;
}

/** The SHA-256 of an SSH public key blob in base64url without padding: a machine id, or a device's id. */
export const keyId = (blob: Buffer) => createHash("sha256").update(blob).digest("base64url");

/** The longest name a device may give itself. */
export const NAME_LENGTH = 60;

/** A device's name as plain text: no control characters, and short enough to show in a list. */
export const cleanName = (name: string) => [...name.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\p{Cc}\p{Cf}]/gu, "")].slice(0, NAME_LENGTH).join("").trim();

const ED25519 = "ssh-ed25519";

const sshString = (data: Buffer | string) => {
	const bytes = typeof data === "string" ? Buffer.from(data, "latin1") : data;
	const length = Buffer.alloc(4);
	length.writeUInt32BE(bytes.length);
	return Buffer.concat([length, bytes]);
};
const uint32 = (n: number) => {
	const out = Buffer.alloc(4);
	out.writeUInt32BE(n);
	return out;
};

/**
 * A new Ed25519 key: the private key in OpenSSH format (matching existing vaults) and its 51-byte
 * `ssh-ed25519` public key blob.
 */
export function newEd25519Key(): { private: string; public: Buffer } {
	const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
	const seed = Buffer.from(jwk.d!, "base64url");
	const pub = Buffer.from(jwk.x!, "base64url");
	const blob = Buffer.concat([sshString(ED25519), sshString(pub)]);
	const check = randomBytes(4);
	let secret = Buffer.concat([check, check, sshString(ED25519), sshString(pub), sshString(Buffer.concat([seed, pub])), sshString("")]);
	const padding = (8 - (secret.length % 8)) % 8;
	secret = Buffer.concat([secret, Buffer.from(Array.from({ length: padding }, (_, i) => i + 1))]);
	const body = Buffer.concat([Buffer.from("openssh-key-v1\0", "latin1"), sshString("none"), sshString("none"), sshString(""), uint32(1), sshString(blob), sshString(secret)]);
	const lines = body.toString("base64").match(/.{1,70}/g)!.join("\n");
	return { private: `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines}\n-----END OPENSSH PRIVATE KEY-----\n`, public: blob };
}

/** The algorithm named at the start of a public key blob. */
function algorithmOf(blob: Buffer): string | undefined {
	if (blob.length < 4) return undefined;
	const length = blob.readUInt32BE(0);
	if (length > blob.length - 4) return undefined;
	return blob.subarray(4, 4 + length).toString("latin1");
}

/** Parses an unencrypted OpenSSH `ssh-ed25519` private key into a Node `KeyObject` and its 51-byte SSH public blob. */
export function parseOpenSshEd25519(pem: string): { privateKey: KeyObject; publicBlob: Buffer } {
	const m = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(pem);
	if (!m) throw new Error("not an OpenSSH private key");
	const buf = Buffer.from(m[1].replace(/\s+/g, ""), "base64");
	const magic = "openssh-key-v1\0";
	if (buf.length < magic.length || buf.subarray(0, magic.length).toString("latin1") !== magic) {
		throw new Error("missing openssh-key-v1 header");
	}
	let at = magic.length;
	const readU32 = (): number => {
		if (at + 4 > buf.length) throw new Error("truncated OpenSSH key");
		const v = buf.readUInt32BE(at);
		at += 4;
		return v;
	};
	const readStr = (): Buffer => {
		const n = readU32();
		if (at + n > buf.length) throw new Error("truncated OpenSSH string");
		const out = buf.subarray(at, at + n);
		at += n;
		return out;
	};
	const cipher = readStr().toString("latin1");
	const kdf = readStr().toString("latin1");
	readStr(); // kdfoptions
	if (cipher !== "none" || kdf !== "none") throw new Error("encrypted OpenSSH keys are not supported");
	const numKeys = readU32();
	if (numKeys < 1) throw new Error("no keys in OpenSSH key");
	const publicBlob = Buffer.from(readStr());
	const priv = readStr();

	let pat = 0;
	const pU32 = (): number => {
		if (pat + 4 > priv.length) throw new Error("truncated private section");
		const v = priv.readUInt32BE(pat);
		pat += 4;
		return v;
	};
	const pStr = (): Buffer => {
		const n = pU32();
		if (pat + n > priv.length) throw new Error("truncated private string");
		const out = priv.subarray(pat, pat + n);
		pat += n;
		return out;
	};
	const c1 = pU32();
	const c2 = pU32();
	if (c1 !== c2) throw new Error("OpenSSH key checkint mismatch");
	const algo = pStr().toString("latin1");
	if (algo !== ED25519) throw new Error(`unsupported OpenSSH key type: ${algo}`);
	const pub32 = pStr();
	const priv64 = pStr();
	if (pub32.length !== 32 || priv64.length !== 64 || !priv64.subarray(32, 64).equals(pub32)) {
		throw new Error("invalid Ed25519 key material");
	}
	const seed = priv64.subarray(0, 32);
	const privateKey = createPrivateKey({
		key: { kty: "OKP", crv: "Ed25519", d: seed.toString("base64url"), x: pub32.toString("base64url") },
		format: "jwk",
	});
	return { privateKey, publicBlob };
}

/** This computer's host key and its paired devices, read once and written through the vault on every change. */
export class AccessStore {
	private kept: Kept;
	private vault: Vault;
	private privateKey: KeyObject;
	private publicBlob: Buffer;
	private writing = Promise.resolve();

	private constructor(vault: Vault, kept: Kept) {
		this.vault = vault;
		this.kept = kept;
		try {
			const parsed = parseOpenSshEd25519(kept.hostKey);
			this.privateKey = parsed.privateKey;
			this.publicBlob = parsed.publicBlob;
		} catch (e) {
			throw new Error(`The access server's host key cannot be read: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/** Reads what the vault holds; makes the host key the first time, and keeps it at once. */
	static async open(vault: Vault): Promise<AccessStore> {
		const text = await vault.load();
		if (text !== undefined) {
			const kept = JSON.parse(text) as Kept;
			return new AccessStore(vault, { hostKey: kept.hostKey, devices: Array.isArray(kept.devices) ? kept.devices : [], ...(typeof kept.relayPassword === "string" && kept.relayPassword ? { relayPassword: kept.relayPassword } : {}) });
		}
		const store = new AccessStore(vault, { hostKey: newEd25519Key().private, devices: [] });
		await vault.save(JSON.stringify(store.kept));
		return store;
	}

	/** The host key's 51-byte RFC 8709 `ssh-ed25519` public key blob. */
	publicKey(): Buffer {
		return Buffer.from(this.publicBlob);
	}

	/** Signs `data` with the host's Ed25519 key, returning a raw 64-byte signature. */
	sign(data: Uint8Array): Buffer {
		return cryptoSign(null, data, this.privateKey);
	}

	/** The SHA-256 fingerprint of the host key's public blob, in base64url: what a pairing link names. */
	machineId(): string {
		return keyId(this.publicBlob);
	}

	devices(): Device[] {
		return this.kept.devices.map((device) => ({ ...device }));
	}

	/** The paired device with exactly this public key blob. */
	find(blob: Buffer): Device | undefined {
		const id = keyId(blob);
		const device = this.kept.devices.find((d) => d.id === id && Buffer.from(d.key, "base64").equals(blob));
		return device && { ...device };
	}

	/** Pairs a device's Ed25519 key under a name. A key that is already paired keeps its entry and gets the new name. */
	async add({ key, name, now = new Date() }: { key: Buffer; name: string; now?: Date }): Promise<Device> {
		if (algorithmOf(key) !== ED25519) throw new Error("Only an Ed25519 key can be paired.");
		const id = keyId(key);
		const device: Device = { id, key: key.toString("base64"), name: cleanName(name), paired: now.toISOString() };
		await this.update((kept) => ({ ...kept, devices: [...kept.devices.filter((d) => d.id !== id), device] }));
		return { ...device };
	}

	/** Forgets a device. Its live sessions are the server's to cut (`AccessServer.cut`). */
	async remove(id: string): Promise<boolean> {
		return this.update((kept) => {
			const devices = kept.devices.filter((d) => d.id !== id);
			return devices.length === kept.devices.length ? kept : { ...kept, devices };
		});
	}

	/** Notes when a device was last connected. */
	async seen(id: string, when = new Date()): Promise<void> {
		await this.update((kept) => {
			if (!kept.devices.some((d) => d.id === id)) return kept;
			return { ...kept, devices: kept.devices.map((d) => (d.id === id ? { ...d, seen: when.toISOString() } : d)) };
		});
	}

	/** The relay server's password, when one is kept. */
	relayPassword(): string | undefined {
		return this.kept.relayPassword;
	}

	/** Keeps the relay server's password, or forgets it (`undefined` or empty). */
	async setRelayPassword(password: string | undefined): Promise<void> {
		const relayPassword = password || undefined;
		await this.update((kept) => (relayPassword === kept.relayPassword ? kept : { ...kept, relayPassword }));
	}

	// Both hosts share this store. Publish a change only after the vault accepted it, and base
	// the next write on the last successful one, even when a previous save failed.
	private update(change: (kept: Kept) => Kept): Promise<boolean> {
		const saved = this.writing.then(async () => {
			const next = change(this.kept);
			if (next === this.kept) return false;
			await this.vault.save(JSON.stringify(next));
			this.kept = next;
			return true;
		});
		this.writing = saved.then(() => {}, () => {});
		return saved;
	}
}
