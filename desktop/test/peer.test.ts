// Pure unit & security tests for peer addressing and TURN/ICE configuration (electron/access/peer.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { iceServerOf, iceServersOf, pathOf, pathOfPair, type RelayServer } from "../../src/access/peer.ts";
import { TURN_PASSWORD, TURN_USER } from "./support/turn.ts";

const relayOn = (port: number, more: Partial<RelayServer> = {}): RelayServer => ({ hostname: "127.0.0.1", port, username: TURN_USER, password: TURN_PASSWORD, ...more });

test("a path is named from the addresses of the pair the connection chose", () => {
	assert.equal(pathOf("192.168.1.20", "192.168.1.10"), "lan");
	assert.equal(pathOf("fe80::1", "fe80::2"), "lan");
	assert.equal(pathOf("fd12::5", "fd12::6"), "lan");
	assert.equal(pathOf("203.0.113.7", "192.168.1.10"), "ipv4");
	assert.equal(pathOf("2001:db8::7", "2001:db8:1::9"), "ipv6");
	assert.equal(pathOf("::ffff:198.51.100.1", "10.0.0.2"), "ipv4");
	// A VPN's shared address space (Tailscale's) is a tunnel, not the same network.
	assert.equal(pathOf("100.113.99.2", "100.101.5.7"), "ipv4");
	// A pair with an address on the relay at either end goes through the relay, whatever the addresses say.
	const at = (type: string, address: string) => ({ type, address });
	assert.equal(pathOfPair({ local: at("relay", "127.0.0.1"), remote: at("relay", "127.0.0.1") }), "relay");
	assert.equal(pathOfPair({ local: at("host", "192.168.1.10"), remote: at("relay", "203.0.113.7") }), "relay");
	assert.equal(pathOfPair({ local: at("relay", "203.0.113.9"), remote: at("prflx", "192.168.1.20") }), "relay");
	assert.equal(pathOfPair({ local: at("host", "192.168.1.10"), remote: at("prflx", "192.168.1.20") }), "lan");
});

test("a TURN server named by the meeting service is not used: only the owner's own relay is", () => {
	// What the library is handed: the service's STUN servers, and a TURN entry from the owner's setting alone.
	const service = [{ urls: `turn:${TURN_USER}:${TURN_PASSWORD}@127.0.0.1:3478` }, { urls: ["turns:127.0.0.1:5349", "stun:stun.example:3478"] }, { urls: "stuns:stun.example:5349" }];
	assert.deepEqual(iceServersOf(service), ["stun:stun.example:3478", "stuns:stun.example:5349"]);
	const relay = relayOn(3478);
	assert.deepEqual(iceServersOf(service, relay), ["stun:stun.example:3478", "stuns:stun.example:5349", iceServerOf(relay)]);
});

test("the relay is handed to the library as an object over UDP, with no credentials in a URL, and a user name and password always written, empty or not", () => {
	assert.deepEqual(iceServerOf({ hostname: "relay.example", port: 3478, username: "u", password: "p" }), { hostname: "relay.example", port: 3478, relayType: "TurnUdp", username: "u", password: "p" });
	// The library refuses a relay without both (it throws "username AND password is needed").
	assert.deepEqual(iceServerOf({ hostname: "::1", port: 3478, username: "", password: "" }), { hostname: "::1", port: 3478, relayType: "TurnUdp", username: "", password: "" });
});
