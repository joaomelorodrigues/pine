import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { fetch as undiciFetch } from "undici";
import { vet } from "../mcp/browser.ts";
import { fetchToFile, isLocalHost, isPrivateAddress, localTarget, publicOnlyAgent } from "../src/net.ts";

test("isPrivateAddress: recognizes IPv4-mapped IPv6 in both dotted and WHATWG hex forms", () => {
	// WHATWG URL canonicalizes http://[::ffff:127.0.0.1]/ to hostname [::ffff:7f00:1].
	for (const ip of [
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
		"::ffff:7f00:0001",
		"0:0:0:0:0:ffff:127.0.0.1",
		"0:0:0:0:0:ffff:7f00:1",
		"::ffff:169.254.169.254",
		"::ffff:a9fe:a9fe",
		"::ffff:10.0.0.1",
		"::ffff:a00:1",
		"::ffff:172.16.0.1",
		"::ffff:ac10:1",
		"::ffff:192.168.1.1",
		"::ffff:c0a8:101",
		"::ffff:100.64.0.1",
		"::ffff:6440:1",
		"::ffff:0.0.0.0",
		"::ffff:0:0",
		"::ffff:192.0.2.44",
		"::ffff:c000:22c",
		"::ffff:127.0.0.1%lo0",
	]) {
		assert.equal(isPrivateAddress(ip), true, ip);
	}
	for (const ip of [
		"::ffff:8.8.8.8",
		"::ffff:808:808",
		"0:0:0:0:0:ffff:8.8.8.8",
		"::ffff:93.184.216.34",
		"::ffff:5db8:d822",
		"::ffff:192.0.43.8",
		"::ffff:c000:2b08",
	]) {
		assert.equal(isPrivateAddress(ip), false, ip);
	}
});

test("isPrivateAddress: recognizes non-canonical, translated, zone-scoped and special IPv6 ranges", () => {
	for (const ip of [
		"::",
		"::0",
		"0:0:0:0:0:0:0:0",
		"::1",
		"::0:1",
		"0:0:0:0:0:0:0:1",
		"0000:0000:0000:0000:0000:0000:0000:0001",
		"::1%lo0",
		"::127.0.0.1",
		"::7f00:1",
		"::ffff:0:127.0.0.1",
		"::ffff:0:7f00:1",
		"64:ff9b::127.0.0.1",
		"64:ff9b::7f00:1",
		"64:ff9b::10.0.0.1",
		"64:ff9b::a9fe:a9fe",
		"64:ff9b::192.168.1.1",
		"64:ff9b::100.64.0.1",
		"64:ff9b::192.0.0.170",
		"0064:ff9b::1",
		"64:ff9b:1::1",
		"64:ff9b:1::8.8.8.8",
		"64:ff9b::1:8.8.8.8",
		"100::1",
		"2001::1",
		"2002:7f00:1::1",
		"2002:a9fe:a9fe::1",
		"2002:c0a8:101::1",
		"fc00::1",
		"fd12:3456::1",
		"fe80::1",
		"fe80::1%eth0",
		"febf::1",
		"fec0::1",
		"ff02::1",
	]) {
		assert.equal(isPrivateAddress(ip), true, ip);
	}
	for (const ip of [
		"2606:4700::1111",
		"2606:2800:220:1::7",
		"2002:808:808::1",
		"64:ff9b::8.8.8.8",
		"64:ff9b::808:808",
		"64:ff9b::140.82.121.6",
		"64:ff9b::8c52:7906",
		"fc::1",
		"fe8::1",
		"ff::1",
		"not-an-ip",
		"",
	]) {
		assert.equal(isPrivateAddress(ip), false, ip);
	}
});

test("localTarget recognizes link-local addresses in browser URL spellings and IPv6 translations", () => {
	for (const url of ["https:/169.254.1.1/", "http://[::ffff:a9fe:101]/", "http://[::ffff:0:a9fe:101]/", "https://[64:ff9b::169.254.1.1]/", "http://[2002:a9fe:101::1]/"]) {
		assert.equal(localTarget(url)?.metadata, true, url);
	}
	assert.equal(localTarget("https://[64:ff9b::192.168.1.1]/")?.metadata, false);
	assert.equal(localTarget("http:localhost:8080")?.key, "localhost:8080");
});

test("isLocalHost, localTarget and browser vet treat IPv4-mapped and expanded IPv6 private hosts as local", async () => {
	assert.equal(isLocalHost("[::ffff:7f00:1]"), true);
	assert.equal(isLocalHost("0:0:0:0:0:0:0:1"), true);
	assert.equal(isLocalHost("[::ffff:808:808]"), false);

	assert.equal(localTarget("http://[::ffff:127.0.0.1]:5173/")?.key, "[::ffff:7f00:1]:5173");
	assert.equal(localTarget("http://[::ffff:169.254.169.254]/")?.key, "[::ffff:a9fe:a9fe]:80");
	assert.equal(localTarget("http://[::ffff:8.8.8.8]:80/"), undefined);

	for (const host of ["[::ffff:7f00:1]", "[::ffff:a9fe:a9fe]", "[0:0:0:0:0:0:0:1]", "[0:0:0:0:0:ffff:127.0.0.1]", "[::127.0.0.1]", "[64:ff9b::7f00:1]", "[64:ff9b:1::808:808]"]) {
		await assert.rejects(() => vet(host, {}), /private address/, host);
	}
});

test("publicOnlyAgent blocks direct private/loopback IP literals before connecting", async (t) => {
	let hits = 0;
	const server = http.createServer((_req, res) => {
		hits++;
		res.writeHead(200).end("secret");
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const port = (server.address() as { port: number }).port;
	const agent = publicOnlyAgent(5_000);
	t.after(() => agent.close());

	for (const url of [`http://127.0.0.1:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, "http://169.254.169.254/latest/meta-data/"]) {
		await assert.rejects(() => undiciFetch(url, { dispatcher: agent, signal: AbortSignal.timeout(2_000) }), /private|refused|fetch failed/i, url);
	}
	assert.equal(hits, 0, "loopback server must never receive a request through publicOnlyAgent");
});

test("fetchToFile rejects non-http(s) URL schemes such as data: and file:", async () => {
	for (const url of ["data:text/plain;base64,aGVsbG8=", "file:///etc/passwd", "ftp://example.com/a"]) {
		await assert.rejects(
			() => fetchToFile({ url, trusted: new Set(), open: true, maxBytes: 1024 }),
			/only http and https/i,
			url,
		);
	}
});
