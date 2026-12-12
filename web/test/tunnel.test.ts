// HTTP/1.1 tunnel parser bounds and framing regression tests (web/src/tunnel.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { responseReader } from "../src/http-response.ts";
import type { Channel } from "../src/ssh.ts";
import { exchange, mediaOf, serviceLine, ServiceTrouble } from "../src/tunnel.ts";

test("malformed service output cannot put a token into the page's error", () => {
	assert.throws(() => serviceLine('{"token":"private-marker",', ""), (e) => e instanceof ServiceTrouble && !e.message.includes("private-marker"));
});

test("response limits apply even when a header ends in the same packet or a chunk never ends", () => {
	const large = `HTTP/1.1 200 OK\r\nX-Pad: ${"a".repeat(70 * 1024)}\r\n\r\n`;
	assert.throws(() => responseReader(() => {}, () => {}).push(Buffer.from(large)), /too large/);
	let seen = 0;
	const reader = responseReader(() => {}, (bytes) => (seen += bytes.length));
	reader.push(Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n20000000\r\npart"));
	assert.equal(seen, 4, "the caller can enforce its byte limit before the whole chunk arrives");
	assert.throws(() => reader.end());
});

function fakeChannel(response: string): Channel {
	let listener: ((data: Uint8Array) => void) | undefined;
	let resolveClosed!: (status: { exitStatus?: number }) => void;
	const closed = new Promise<{ exitStatus?: number }>((r) => (resolveClosed = r));
	return {
		onData: (fn) => {
			listener = fn;
		},
		onStderr: () => {},
		send: async () => {
			queueMicrotask(() => {
				listener?.(new TextEncoder().encode(response));
				resolveClosed({ exitStatus: 0 });
			});
		},
		close: async () => {
			resolveClosed({ exitStatus: 0 });
		},
		closed,
	};
}

const REQ = { method: "GET", path: "/", host: "127.0.0.1", headers: {} };

test("exchange rejects negative and malformed chunk sizes without looping", async () => {
	for (const raw of [
		"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n-5\r\nhello\r\n0\r\n\r\n",
		"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n+5\r\nhello\r\n0\r\n\r\n",
		"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nxyz\r\n0\r\n\r\n",
	]) {
		await assert.rejects(
			() => exchange(fakeChannel(raw), REQ, () => {}, () => {}),
			/chunk/,
		);
	}
});

test("exchange rejects invalid or negative Content-Length headers", async () => {
	for (const len of ["abc", "-10", "12.5", "1e5"]) {
		const raw = `HTTP/1.1 200 OK\r\nContent-Length: ${len}\r\n\r\nhello`;
		await assert.rejects(
			() => exchange(fakeChannel(raw), REQ, () => {}, () => {}),
			/Content-Length/,
		);
	}
});

test("exchange rejects unbounded response headers over 64 KiB", async () => {
	const raw = `HTTP/1.1 200 OK\r\nX-Pad: ${"a".repeat(70 * 1024)}`;
	await assert.rejects(
		() => exchange(fakeChannel(raw), REQ, () => {}, () => {}),
		/too large/,
	);
});

test("mediaOf rejects uppercase image/SVG+xml content types", async () => {
	const raw = "HTTP/1.1 200 OK\r\nContent-Type: image/SVG+xml\r\nContent-Length: 6\r\n\r\n<svg/>";
	const daemon = {
		connection: { forward: async () => fakeChannel(raw) } as any,
		host: "127.0.0.1",
		port: 4159,
		token: "tok",
	};
	await assert.rejects(
		() => mediaOf(daemon, "/media/tool/drawing"),
		/not shown/,
	);
});
