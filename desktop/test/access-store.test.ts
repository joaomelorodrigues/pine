// What the access server keeps (src/access/store.ts): this computer's host key and the paired
// devices, through a vault the caller hands in. The test's vault is memory; the app's encrypts.
import assert from "node:assert/strict";
import { createHash, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { verifyEd25519Blob } from "../../src/access/native.ts";
import { AccessStore, keyId, memoryVault, newEd25519Key, parseOpenSshEd25519 } from "../../src/access/store.ts";

test("access store: a host key is made on first use and kept; the machine id is its SHA-256 in base64url", async () => {
	const vault = memoryVault();
	const store = await AccessStore.open(vault);
	assert.ok(vault.text, "the key was handed to the vault");
	const parsed = parseOpenSshEd25519((JSON.parse(vault.text) as { hostKey: string }).hostKey);
	assert.ok(parsed.publicBlob.equals(store.publicKey()));
	const expected = createHash("sha256").update(parsed.publicBlob).digest("base64url");
	assert.equal(store.machineId(), expected);
	assert.match(store.machineId(), /^[A-Za-z0-9_-]{43}$/);

	const again = await AccessStore.open(vault);
	assert.equal(again.machineId(), store.machineId(), "the same key the next time");
});

test("access store: every Ed25519 key it makes parses and signs cleanly, a leading zero byte included", () => {
	for (let i = 0; i < 1000; i++) {
		const made = newEd25519Key();
		const parsed = parseOpenSshEd25519(made.private);
		assert.ok(parsed.publicBlob.equals(made.public), `key ${i}: the public blob`);
		const data = Buffer.from(`data ${i}`);
		const sig = cryptoSign(null, data, parsed.privateKey);
		assert.equal(verifyEd25519Blob(made.public, data, sig), true);
	}
});

test("access store: a paired device is found by its key, and once removed it is not", async () => {
	const vault = memoryVault();
	const store = await AccessStore.open(vault);
	const phone = newEd25519Key();
	const other = newEd25519Key();
	const device = await store.add({ key: phone.public, name: "Chrome on Android", now: new Date("2026-11-20T10:00:00Z") });
	assert.equal(device.id, keyId(phone.public));
	assert.equal(device.name, "Chrome on Android");
	assert.equal(device.paired, "2026-11-20T10:00:00.000Z");
	assert.equal(store.find(phone.public)?.id, device.id);
	assert.equal(store.find(other.public), undefined);

	const reopened = await AccessStore.open(vault);
	assert.deepEqual(reopened.devices(), [device], "the list is kept");

	assert.equal(await reopened.remove(device.id), true);
	assert.equal(reopened.find(phone.public), undefined);
	assert.deepEqual((await AccessStore.open(vault)).devices(), []);
});

test("access store: only Ed25519 keys are paired, and a name is plain text of 60 characters at most", async () => {
	const store = await AccessStore.open(memoryVault());
	// Non-Ed25519 public key blob (ecdsa-sha2-nistp256 prefix) must be rejected.
	const algo = Buffer.from("ecdsa-sha2-nistp256", "latin1");
	const nonEd = Buffer.alloc(4 + algo.length + 32);
	nonEd.writeUInt32BE(algo.length, 0);
	algo.copy(nonEd, 4);
	await assert.rejects(store.add({ key: nonEd, name: "x" }));
	const phone = newEd25519Key();
	const device = await store.add({ key: phone.public, name: `a\u001b[31mb\n${"c".repeat(100)}` });
	assert.equal(device.name, `ab${"c".repeat(58)}`);
});

test("access store: when a device was last seen is kept", async () => {
	const vault = memoryVault();
	const store = await AccessStore.open(vault);
	const phone = newEd25519Key();
	const device = await store.add({ key: phone.public, name: "phone" });
	await store.seen(device.id, new Date("2026-11-21T08:00:00Z"));
	assert.equal((await AccessStore.open(vault)).devices()[0].seen, "2026-11-21T08:00:00.000Z");
});
