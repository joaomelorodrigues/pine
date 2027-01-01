// Being found on the local network (electron/access/nearby.ts): what the announcement says, that the
// library is made only while something is announced, and which `pine:` addresses the app takes.
// A stand-in for the library: no multicast leaves the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAnnouncer, flushed, isPairAddress, type Mdns, type MdnsService, NEARBY_PORT, NEARBY_TYPE, pairAddress, txtOf } from "../../src/access/nearby.ts";
import { isTestServiceHost, testServiceOf } from "../src/machines.ts";

const ID = "A".repeat(43);
const SERVICE = "https://pine.example.workers.dev";
const NONCE = "n".repeat(22);

/** A stand-in for bonjour-service: what was published, withdrawn (with a goodbye) and destroyed, in order. */
function fakeLibrary() {
	const made: Array<{ published: any[]; services: MdnsService[]; destroyed: boolean }> = [];
	const log: string[] = [];
	const make = (): Mdns => {
		const one = { published: [] as any[], services: [] as MdnsService[], destroyed: false };
		made.push(one);
		return {
			publish: (config) => {
				one.published.push(config);
				log.push(`publish ${config.txt.nonce}`);
				const service: MdnsService = {
					records: () => [
						{ name: "_pine._tcp.local", type: "PTR", ttl: 28800, data: `${config.name}._pine._tcp.local` },
						{ name: `${config.name}._pine._tcp.local`, type: "SRV", ttl: 120, data: { port: config.port, target: "mac.local" } },
						{ name: `${config.name}._pine._tcp.local`, type: "TXT", ttl: 4500, data: config.txt },
					],
					stop: (done) => {
						log.push(`goodbye ${config.txt.nonce}`);
						setImmediate(() => done?.());
					},
				};
				one.services.push(service);
				return service;
			},
			destroy: () => {
				one.destroyed = true;
				log.push("destroy");
			},
		};
	};
	return { made, make, log };
}

const settled = () => new Promise((r) => setTimeout(r, 20));

test("nearby: the record says the version, the machine id, the service and the nonce, under _pine._tcp, and no name of the computer's", async () => {
	const lib = fakeLibrary();
	const announcer = createAnnouncer(lib.make);
	announcer.announce({ id: ID, service: SERVICE, nonce: NONCE });
	await settled();
	assert.equal(lib.made.length, 1);
	const [config] = lib.made[0].published;
	assert.equal(config.type, NEARBY_TYPE);
	assert.equal(config.protocol, "tcp");
	assert.equal(config.port, NEARBY_PORT);
	assert.equal(config.name, "Pine AAAAAAAA");
	assert.deepEqual(config.txt, { v: "1", id: ID, service: SERVICE, nonce: NONCE });
	assert.deepEqual(txtOf({ id: ID, service: SERVICE, nonce: NONCE }), config.txt);
});

test("nearby: a new nonce withdraws the record before with a goodbye, then publishes, with the cache-flush bit on the computer's own records", async () => {
	const lib = fakeLibrary();
	const announcer = createAnnouncer(lib.make);
	announcer.announce({ id: ID, service: SERVICE, nonce: "a".repeat(22) });
	announcer.announce({ id: ID, service: SERVICE, nonce: "b".repeat(22) });
	announcer.announce({ id: ID, service: SERVICE, nonce: "c".repeat(22) });
	await settled();
	assert.deepEqual(lib.log, [`publish ${"a".repeat(22)}`, `goodbye ${"a".repeat(22)}`, `publish ${"b".repeat(22)}`, `goodbye ${"b".repeat(22)}`, `publish ${"c".repeat(22)}`], "only one TXT record is served at a time");
	assert.equal(lib.made.length, 1, "one library, one socket");
	const records = lib.made[0].services.at(-1)!.records();
	assert.deepEqual(records.map((r) => [r.type, r.flush === true]), [["PTR", false], ["SRV", true], ["TXT", true]]);
	assert.deepEqual(flushed([{ name: "x", type: "PTR", ttl: 1, data: "y" }]), [{ name: "x", type: "PTR", ttl: 1, data: "y" }]);
});

test("nearby: nothing is made before an announcement; a stop says goodbye, then destroys the library (its socket)", async () => {
	const lib = fakeLibrary();
	const announcer = createAnnouncer(lib.make);
	announcer.announce(undefined);
	await settled();
	assert.equal(lib.made.length, 0);
	announcer.announce({ id: ID, service: SERVICE, nonce: NONCE });
	announcer.announce(undefined);
	await settled();
	assert.deepEqual(lib.log, [`publish ${NONCE}`, `goodbye ${NONCE}`, "destroy"]);
	announcer.announce({ id: ID, service: "https://other.example", nonce: NONCE });
	announcer.stop();
	await settled();
	assert.equal(lib.made.length, 2);
	assert.equal(lib.made[1].destroyed, true);
	assert.deepEqual(lib.log.slice(-2), [`goodbye ${NONCE}`, "destroy"]);
});

test("nearby: only pine://pair opens a pairing; the mobile app's links and anything else under pine: do not", () => {
	for (const ok of ["pine://pair", "pine://pair/", "PINE://pair", " pine://pair ", "pine://pair?service=https%3A%2F%2Fpine-pr-1.drcmda.workers.dev"]) assert.equal(isPairAddress(ok), true, ok);
	for (const no of ["pine://pair?service=https%3A%2F%2Fx&id=a&code=b", "pine://pair#x", "pine://pairs", "pine://other", "https://pine/pair", "pine:pair", ""]) assert.equal(isPairAddress(no), false, no);
});

test("nearby: pine://pair?service= hands on the web client's address as written, and nothing more; the mobile app's form is no pair address", () => {
	assert.deepEqual(pairAddress("pine://pair"), {});
	assert.deepEqual(pairAddress("pine://pair?service=https%3A%2F%2Fpine-pr-134.drcmda.workers.dev"), { service: "https://pine-pr-134.drcmda.workers.dev" });
	assert.deepEqual(pairAddress("pine://pair?service=%E0%A4%A"), {}, "an address that cannot be read is none");
	for (const no of ["pine://pair?service=https%3A%2F%2Fx&id=a&code=b", "pine://pair?id=a", "pine://pair?service=", "pine://pair?service=a&service=b", "pine://pair?service=x#y"]) assert.equal(pairAddress(no), undefined, no);
});

/** The test services: one allow-list for the Pine app (which pairs there) and the web client's page (which says how). */
const TEST_SERVICES = ["https://pine-pr-134.drcmda.workers.dev", "https://pine-pr-1.drcmda.workers.dev", "https://pine-next.drcmda.workers.dev", "http://localhost:8787", "http://127.0.0.1:5173"];
const NOT_TEST_SERVICES = [
	"https://pine-main.drcmda.workers.dev",
	"https://pine-pr-1.drcmda.workers.dev.evil.com",
	"https://pine-pr-01.drcmda.workers.dev",
	"https://pine-pr-1.drcmda.workers.dev/",
	"https://pine-pr-1.drcmda.workers.dev/#pair=x",
	"https://u:p@pine-pr-1.drcmda.workers.dev",
	"http://pine-next.drcmda.workers.dev",
	"https://PINE-NEXT.drcmda.workers.dev",
	"https://localhost:8787",
	"http://localhost",
	"http://localhost:0",
	"http://localhost:70000",
	"http://localhost.evil.com:8787",
	"http://[::1]:8787",
	"pine-pr-1.drcmda.workers.dev",
	"",
];

test("test services: exactly a pull request's, next's or this computer's origin", () => {
	for (const origin of TEST_SERVICES) assert.equal(testServiceOf(origin), origin, origin);
	for (const no of NOT_TEST_SERVICES) assert.equal(testServiceOf(no), undefined, no);
});

test("test services: the web client's page knows a preview by its host, the official service is none", () => {
	for (const origin of TEST_SERVICES) assert.equal(isTestServiceHost(new URL(origin).host), true, origin);
	for (const no of ["pine-main.drcmda.workers.dev", "pine-pr-1.drcmda.workers.dev.evil.com", "example.com", "localhost", "", undefined]) assert.equal(isTestServiceHost(no), false, String(no));
});
