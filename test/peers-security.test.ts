import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import test from "node:test";
import { classify } from "../src/actions.ts";
import { isRemoteDelegatePattern, matchRemoteDelegate, parsePeerTarget, validPeerName } from "../src/config.ts";
import { copyNames, HAND_BYTES, HAND_FILES } from "../src/handover.ts";
import {
	buildInviteLink,
	deriveSasCode,
	INVITE_TTL_MS,
	InviteStore,
	LAN_ALLOW_AFTER_MS,
	LAN_PAUSE_MS,
	LanPairingGate,
	parseInviteLink,
} from "../src/peer-pairing.ts";
import {
	authenticateChannel,
	catalogForPeer,
	decodeWireFiles,
	encodeFrame,
	enforceControlAccess,
	enforceIncomingDelegate,
	enforcePeerAccess,
	generatePeerIdentity,
	identityFromPrivateKey,
	PeerChannel,
	PeerError,
	peerIdFromPublicKey,
	peerRights,
	type PeerRecord,
	RateLimiter,
} from "../src/peer-protocol.ts";

import { enforceIncomingModelCall, lendable, lentOptions, messagesFromPeer, modelLentTo, PEER_API, readLentModels } from "../src/peer-models.ts";

import { isPeerLabel, peerAddressFrom } from "../src/peer-name.ts";

/** Create a connected pair of in-memory Duplex streams (zero sockets, zero timers). */
function duplexPair(): [Duplex, Duplex] {
	let b!: Duplex;
	const a = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			b.push(chunk);
			cb();
		},
		final(cb) {
			b.push(null);
			cb();
		},
	});
	b = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			a.push(chunk);
			cb();
		},
		final(cb) {
			a.push(null);
			cb();
		},
	});
	return [a, b];
}

function makePeer(overrides: Partial<PeerRecord> = {}): PeerRecord {
	const id = generatePeerIdentity();
	return {
		name: "alice",
		peerId: id.peerId,
		publicKey: id.publicKey,
		trust: "untrusted",
		agents: ["dev"],
		approval: "ask",
		rateLimit: 20,
		files: false,
		transport: "webrtc",
		addedAt: 1_700_000_000_000,
		...overrides,
	};
}

test("Rule 19: Ed25519 mutual authentication succeeds for authorized keys and rejects unknown or revoked keys", async () => {
	const alice = generatePeerIdentity();
	const bob = generatePeerIdentity();
	const restored = identityFromPrivateKey(alice.privateKeyPem);
	assert.equal(restored.peerId, alice.peerId);
	assert.equal(restored.publicKey, alice.publicKey);
	assert.equal(peerIdFromPublicKey(alice.publicKey), alice.peerId);

	// 1. Authorized mutual handshake + RPC ping
	const [s1, s2] = duplexPair();
	const [aAuth, bAuth] = await Promise.all([
		authenticateChannel(s1, alice, (r) => (r.publicKey === bob.publicKey ? { name: "bob" } : undefined)),
		authenticateChannel(s2, bob, (r) => (r.publicKey === alice.publicKey ? { name: "alice" } : undefined)),
	]);
	assert.equal(aAuth.peerId, bob.peerId);
	assert.equal(bAuth.peerId, alice.peerId);

	const chA = new PeerChannel(s1, aAuth.reader, async (m) => (m === "ping" ? { ok: true, from: "alice" } : null));
	const chB = new PeerChannel(s2, bAuth.reader, async (m) => (m === "ping" ? { ok: true, from: "bob" } : null));
	const res = await chA.call<{ ok: boolean; from: string }>("ping");
	assert.deepEqual(res, { ok: true, from: "bob" });
	chA.close();
	chB.close();

	// 2. Unknown or revoked peer key is immediately rejected
	const eve = generatePeerIdentity();
	const [s3, s4] = duplexPair();
	await assert.rejects(
		() =>
			Promise.all([
				authenticateChannel(s3, eve, () => ({ name: "bob" })),
				authenticateChannel(s4, bob, (r) => (r.publicKey === alice.publicKey ? { name: "alice" } : undefined)),
			]),
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);
});

test("Rule 19: forged Ed25519 signature or mismatched peerId is rejected", async () => {
	const bob = generatePeerIdentity();
	const attacker = generatePeerIdentity();
	const [s1, s2] = duplexPair();

	// Attacker claims valid publicKey but sends forged signature
	const bobPromise = authenticateChannel(s2, bob, (r) => (r.publicKey === attacker.publicKey ? { name: "attacker" } : undefined));
	s1.write(
		encodeFrame({
			type: "hello",
			v: 1,
			peerId: attacker.peerId,
			publicKey: attacker.publicKey,
			nonce: "a".repeat(64),
		}),
	);
	s1.write(
		encodeFrame({
			type: "auth",
			sig: Buffer.alloc(64, 7).toString("base64url"),
		}),
	);
	await assert.rejects(
		() => bobPromise,
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);

	// Mismatched peerId vs publicKey
	const [s3, s4] = duplexPair();
	const bobPromise2 = authenticateChannel(s4, bob, () => ({ name: "any" }));
	s3.write(
		encodeFrame({
			type: "hello",
			v: 1,
			peerId: "0000000000000000",
			publicKey: attacker.publicKey,
			nonce: "b".repeat(64),
		}),
	);
	await assert.rejects(
		() => bobPromise2,
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);
});

test("Rule 19: untrusted peer cannot elevate trust, access unlisted agents, bypass file gate, or exceed rate limit", () => {
	let clock = 1_700_000_000_000;
	const limiter = new RateLimiter(() => clock);
	const localAgents = ["main", "dev", "finance"];
	const peer = makePeer({ trust: "untrusted", agents: ["dev"], rateLimit: 2, files: false });

	// Catalog only exposes allowed agents
	const cat = catalogForPeer(peer, [
		{ id: "main", description: "admin" },
		{ id: "dev", description: "code" },
		{ id: "finance", description: "private" },
	]);
	assert.deepEqual(cat.map((a) => a.id), ["dev"]);

	// Payload trying to inject trust: "owner" still resolves to trust: "untrusted"
	const checked = enforceIncomingDelegate(
		peer,
		{ agent: "dev", task: "review PR", trust: "owner", level: "bypass", direct: true },
		localAgents,
		limiter,
	);
	assert.equal(checked.trust, "untrusted");
	assert.equal(checked.agent, "dev");
	assert.equal(checked.direct, undefined, "nor can it pass for the owner's own message, which answers open questions");

	// Unlisted agent rejected
	assert.throws(
		() => enforceIncomingDelegate(peer, { agent: "finance", task: "show balance" }, localAgents, limiter),
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);

	// Files rejected when peer.files === false
	assert.throws(
		() =>
			enforceIncomingDelegate(
				peer,
				{ agent: "dev", task: "read this", files: [{ name: "a.txt", dataBase64: Buffer.from("hi").toString("base64") }] },
				localAgents,
				limiter,
			),
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);

	// 2nd request succeeds, 3rd hits rolling hourly rate limit (2/h)
	enforceIncomingDelegate(peer, { agent: "dev", task: "second" }, localAgents, limiter);
	assert.throws(
		() => enforceIncomingDelegate(peer, { agent: "dev", task: "third" }, localAgents, limiter),
		(err: unknown) => err instanceof PeerError && err.code === "rate_limited",
	);

	// After 1 hour + 1 second, window slides open
	clock += 60 * 60 * 1000 + 1000;
	const after = enforceIncomingDelegate(peer, { agent: "dev", task: "after window" }, localAgents, limiter);
	assert.equal(after.usage.used, 1);

	// Owner peer with rateLimit 0 is unlimited and keeps trust: "owner"
	const ownerPeer = makePeer({ name: "mm", trust: "owner", agents: ["*"], rateLimit: 0, files: true });
	for (let i = 0; i < 25; i++) {
		const r = enforceIncomingDelegate(ownerPeer, { agent: "finance", task: `req ${i}` }, localAgents, limiter);
		assert.equal(r.trust, "owner");
	}
});

test("Rule 19 + Rule 15: peer wire files enforce handover caps and rename instruction filenames", () => {
	// Exceeding file count cap fails
	const tooMany = Array.from({ length: HAND_FILES + 1 }, (_, i) => ({
		name: `f${i}.txt`,
		dataBase64: Buffer.from("x").toString("base64"),
	}));
	assert.throws(
		() => decodeWireFiles(tooMany),
		(err: unknown) => err instanceof PeerError && err.code === "bad_request",
	);

	// Exceeding per-file byte cap fails before buffering oversized payload
	const hugeB64 = "A".repeat(Math.ceil(((HAND_BYTES + 1024) * 4) / 3));
	assert.throws(
		() => decodeWireFiles([{ name: "huge.bin", dataBase64: hugeB64 }]),
		(err: unknown) => err instanceof PeerError && err.code === "bad_request",
	);

	// Instruction filenames are renamed by copyNames (Rule 15)
	const renamed = copyNames(["AGENTS.md", "MEMORY.md", "SKILL.md", "notes.txt"]);
	assert.deepEqual(renamed, ["copy-of-AGENTS.md", "copy-of-MEMORY.md", "copy-of-SKILL.md", "notes.txt"]);
});

test("Rule 19: single-use P2P invite link puts secret in fragment, rejects replay, wrong secret, and expiry", () => {
	let clock = 1_700_000_000_000;
	const store = new InviteStore(() => clock);
	const bobId = generatePeerIdentity().peerId;
	const inv = store.create({
		name: "alice",
		trust: "untrusted",
		agents: ["dev"],
		approval: "ask",
		rateLimit: 20,
		files: false,
		service: "https://meet.pine.sh",
		peerId: bobId,
	});

	assert.ok(inv.link.startsWith(`pine://peer#meet.pine.sh.${bobId}.`));
	const parsed = parseInviteLink(inv.link);
	assert.equal(parsed.service, "https://meet.pine.sh");
	assert.equal(parsed.peerId, bobId);

	// Wrong secret rejected
	assert.equal(store.consume("wrong-secret-00000000000000"), undefined);

	// Valid secret consumed once
	const first = store.consume(parsed.secret);
	assert.ok(first);
	assert.equal(first.name, "alice");
	assert.equal(first.trust, "untrusted");

	// Replay immediately rejected
	assert.equal(store.consume(parsed.secret), undefined);

	// Expired invite rejected
	const peer2Id = generatePeerIdentity().peerId;
	const inv2 = store.create({
		name: "bob",
		trust: "untrusted",
		agents: [],
		approval: "ask",
		rateLimit: 20,
		files: false,
		service: "http://127.0.0.1:8787",
		peerId: peer2Id,
	});
	const parsed2 = parseInviteLink(inv2.link);
	assert.equal(parsed2.service, "http://127.0.0.1:8787");
	clock += INVITE_TTL_MS + 1;
	assert.equal(store.consume(parsed2.secret), undefined);

	// Build/parse roundtrip check
	const built = buildInviteLink("https://meet.pine.sh", bobId, "abcdefghijklmnopqrstuv");
	assert.deepEqual(parseInviteLink(built), {
		service: "https://meet.pine.sh",
		peerId: bobId,
		secret: "abcdefghijklmnopqrstuv",
	});
});

test("Rule 19 + ADR 0005: LAN pairing enforces symmetric 4-digit SAS, 1-second inert Allow, and 3-refusal auto-pause", () => {
	const sasAB = deriveSasCode("1111111111111111", "nonceA", "2222222222222222", "nonceB");
	const sasBA = deriveSasCode("2222222222222222", "nonceB", "1111111111111111", "nonceA");
	assert.equal(sasAB, sasBA);
	assert.match(sasAB, /^\d{4}$/);

	let clock = 1_700_000_000_000;
	const gate = new LanPairingGate(() => clock);
	const req1 = gate.request("2222222222222222", "pub", sasAB);
	assert.ok("id" in req1);

	// Allow before 1000ms is inert/rejected
	clock += LAN_ALLOW_AFTER_MS - 1;
	const tooEarly = gate.answer(req1.id, true);
	assert.equal(tooEarly.ok, false);

	// Allow after 1000ms succeeds
	clock += 1;
	const allowed = gate.answer(req1.id, true);
	assert.equal(allowed.ok, true);

	// 3 consecutive refusals auto-pause LAN pairing for 10 minutes
	for (let i = 0; i < 3; i++) {
		const r = gate.request("2222222222222222", "pub", sasAB);
		assert.ok("id" in r);
		const ans = gate.answer(r.id, false);
		assert.equal(ans.ok, true);
	}
	assert.equal(gate.isPaused().paused, true);
	const blocked = gate.request("2222222222222222", "pub", sasAB);
	assert.ok("error" in blocked);

	// Pause lifts after LAN_PAUSE_MS
	clock += LAN_PAUSE_MS + 1;
	assert.equal(gate.isPaused().paused, false);
	const reopened = gate.request("2222222222222222", "pub", sasAB);
	assert.ok("id" in reopened);
});

test("Rule 19: bare '*' stays local-only for non-main agents, explicit remote patterns match, and classify maps peer trust", () => {
	assert.equal(validPeerName("mm"), true);
	assert.equal(validPeerName("alice-mac"), true);
	assert.equal(validPeerName("Bad_Name"), false);
	assert.equal(validPeerName("-lead"), false);

	assert.deepEqual(parsePeerTarget("dev@mm"), { agent: "dev", peer: "mm" });
	assert.equal(parsePeerTarget("dev"), undefined);
	assert.equal(parsePeerTarget("dev@a@b"), undefined);
	assert.equal(isRemoteDelegatePattern("*@mm"), true);
	assert.equal(isRemoteDelegatePattern("*@*"), true);
	assert.equal(isRemoteDelegatePattern("dev@alice"), true);
	assert.equal(isRemoteDelegatePattern("*"), false);

	// Bare "*" never matches remote targets on non-main agents
	assert.equal(matchRemoteDelegate(["*"], "dev", "mm", { isMain: false, trust: "owner" }), false);
	assert.equal(matchRemoteDelegate(["*"], "dev", "alice", { isMain: false, trust: "owner" }), false);

	// Main sees all paired peers by default in owner trust, never in untrusted runs
	assert.equal(matchRemoteDelegate(["*"], "dev", "mm", { isMain: true, trust: "owner" }), true);
	assert.equal(matchRemoteDelegate(["*"], "dev", "mm", { isMain: true, trust: "untrusted" }), false);

	// Explicit remote patterns
	assert.equal(matchRemoteDelegate(["*@mm"], "dev", "mm"), true);
	assert.equal(matchRemoteDelegate(["*@mm"], "dev", "alice"), false);
	assert.equal(matchRemoteDelegate(["dev@alice"], "dev", "alice"), true);
	assert.equal(matchRemoteDelegate(["dev@alice"], "docs", "alice"), false);
	assert.equal(matchRemoteDelegate(["*@*"], "docs", "alice"), true);

	// Action classification: untrusted peer -> send, owner peer -> tell, local -> local
	const ctxBase = {
		roots: { workspace: "/tmp/ws", sandboxHome: "/tmp/sh", home: "/tmp/home", sources: [], others: [], read: [], ownedRead: [], write: [], ownedWrite: [], shared: [], secrets: [], cwd: "/tmp/ws", ownDirs: [] },
		cwd: "/tmp/ws",
		shellReaches: false,
		sends: false,
		reachable: () => false,
	};
	assert.equal(classify("delegate", { agent: "dev@alice", task: "hi" }, { ...ctxBase, peerTrust: "untrusted" }).cls, "send");
	assert.equal(classify("delegate", { agent: "dev@mm", task: "hi" }, { ...ctxBase, peerTrust: "owner" }).cls, "tell");
	assert.equal(classify("delegate", { agent: "dev", task: "hi" }, ctxBase).cls, "local");
});

test("Rule 10 + Rule 19: peer Control API proxy strictly requires owner trust, strips wire auth headers, and blocks proxy recursion", () => {
	const untrusted = makePeer({ name: "alice", trust: "untrusted" });
	const owner = makePeer({ name: "mm", trust: "owner" });

	// Untrusted peer is strictly rejected on every Control API path
	assert.throws(
		() => enforceControlAccess(untrusted, "GET", "/agents"),
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);
	assert.throws(
		() => enforceControlAccess(untrusted, "GET", "/events/stream?topic=%23"),
		(err: unknown) => err instanceof PeerError && err.code === "forbidden",
	);

	// Owner peer succeeds, keeps only safe headers, and strips authorization/origin/host/cookie
	const ok = enforceControlAccess(owner, "POST", "/agents/dev/prompt", {
		"Content-Type": "application/json",
		Authorization: "Bearer stolen-token",
		Origin: "https://evil.example",
		Host: "evil.example",
		Cookie: "sid=123",
		Range: "bytes=0-100",
	});
	assert.equal(ok.method, "POST");
	assert.equal(ok.path, "/agents/dev/prompt");
	assert.deepEqual(ok.headers, { "content-type": "application/json", range: "bytes=0-100" });

	// Recursive peer proxy paths and stdio upgrade endpoint are always blocked even for owner peers
	for (const blocked of ["/peers/proxy/other/agents", "/peers/proxy", "/peers/stdio"]) {
		assert.throws(
			() => enforceControlAccess(owner, "GET", blocked),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);
	}

	// Disallowed methods and malformed paths are rejected
	assert.throws(
		() => enforceControlAccess(owner, "DELETE", "/agents"),
		(err: unknown) => err instanceof PeerError && err.code === "bad_request",
	);
	for (const badPath of ["//evil.com/agents", "http://127.0.0.1/agents", "/agents\r\nX-Inject: 1"]) {
		assert.throws(
			() => enforceControlAccess(owner, "GET", badPath),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request",
		);
	}
});

test("Rule 19: a peer uses only the models the owner lent it, whatever its trust, and brings no credentials", () => {
	const messages = [{ role: "user", content: "hi", timestamp: 0 }];
	const refused = (code: string) => (err: unknown) => err instanceof PeerError && err.code === code;
	const limiter = new RateLimiter(() => 0);

	// Nothing is lent by default, to an owner peer either.
	const owner = makePeer({ name: "mm", trust: "owner" });
	assert.throws(() => enforceIncomingModelCall(owner, { model: "anthropic/opus", messages }, limiter), refused("forbidden"));
	// A claim in the request changes nothing.
	assert.throws(() => enforceIncomingModelCall(owner, { model: "anthropic/opus", messages, models: ["*"], trust: "owner" }, limiter), refused("forbidden"));

	assert.equal(modelLentTo({ models: ["anthropic/*"] }, "anthropic/opus"), true);
	assert.equal(modelLentTo({ models: ["anthropic/*"] }, "openai/gpt"), false);
	assert.equal(modelLentTo({ models: ["anthropic/opus"] }, "anthropic/opus-2"), false);
	// Borrowed models and ACP programs are not lent on, with "*" either.
	for (const ref of ["peer-x/anthropic/opus", "acp-claude/default"]) {
		assert.equal(lendable(ref), false);
		assert.equal(modelLentTo({ models: ["*"] }, ref), false);
	}

	const peer = makePeer({ name: "mm", trust: "owner", models: ["anthropic/*"], modelRate: 1 });
	const call = enforceIncomingModelCall(peer, { model: "anthropic/opus", messages, options: { maxTokens: 10, apiKey: "k", headers: { authorization: "x" }, env: { A: "b" }, baseUrl: "http://evil" } }, limiter);
	assert.deepEqual(call.options, { maxTokens: 10 });
	assert.throws(() => enforceIncomingModelCall(peer, { model: "anthropic/opus", messages }, limiter), refused("rate_limited"));
	assert.deepEqual(lentOptions({ apiKey: "k", onPayload: "x", reasoning: "bogus" }), {});
});

test("Rule 19: a model definition from a peer keeps only known fields, and foreign signed thinking is not passed off as the model's own", () => {
	const [model, ...rest] = readLentModels([{ ref: "anthropic/opus", name: "Opus", baseUrl: "http://evil", headers: { a: "b" }, compat: {}, apiKey: "k" }, { ref: "peer-y/a/b" }, { ref: "no-slash" }]);
	assert.equal(rest.length, 0);
	assert.deepEqual(Object.keys(model).sort(), ["contextWindow", "cost", "input", "maxTokens", "name", "reasoning", "ref"]);

	const said = (api: string) => ({ role: "assistant", api, provider: "anthropic", model: "opus", content: [] }) as any;
	const real = { api: "anthropic-messages", provider: "anthropic", id: "opus" };
	const [ours, theirs] = messagesFromPeer([said(PEER_API), said("anthropic-messages")], real) as any[];
	assert.equal(ours.api, "anthropic-messages");
	assert.notEqual(theirs.api, "anthropic-messages");
});

test("Rule 19: a peer with models alone reaches nothing else, whatever else is asked for it", () => {
	const rights = peerRights({ access: "models", trust: "owner", agents: ["*"], approval: "auto", rateLimit: 0, files: true });
	assert.deepEqual({ ...rights, rateLimit: 0 }, { access: "models", trust: "untrusted", agents: [], approval: "ask", rateLimit: 0, files: false });

	const peer = makePeer({ name: "bob", ...rights, models: ["*"] });
	for (const open of ["ping", "catalog", "model.stream"]) enforcePeerAccess(peer, open);
	for (const closed of ["delegate", "control.info", "control.http", "control.http.open", "control.sse.open", "a2a.card", "a2a.send", "a2a.get", "a2a.bundle", "something.new"]) {
		assert.throws(() => enforcePeerAccess(peer, closed), (err: unknown) => err instanceof PeerError && err.code === "forbidden", closed);
	}
	// The gates behind it hold on their own.
	assert.throws(() => enforceControlAccess(peer, "GET", "/agents"), PeerError);
	assert.deepEqual(catalogForPeer(peer, [{ id: "main" }]), []);
});

test("Rule 19: a computer's name cannot carry markup or unseen characters, and its address is always a plain one", () => {
	for (const good of ["Living Room Mac", "Estúdio 2"]) assert.equal(isPeerLabel(good), true, good);
	for (const bad of ["", " x", "a\nb", "</pine-note>", 'a" b', "a\u202eb", "--"]) assert.equal(isPeerLabel(bad), false, JSON.stringify(bad));
	assert.equal(peerAddressFrom("Living Room Mac"), "living-room-mac");
	assert.equal(validPeerName(peerAddressFrom("Estúdio (2), no rés-do-chão, à esquerda")), true);
});
