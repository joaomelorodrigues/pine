import assert from "node:assert/strict";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { publicOnlyAgent } from "../src/net.ts";
import { sseParser, wire } from "../src/sources/stream.ts";
import { Client } from "../src/tui/client.ts";
import { harness, mockMsg, sleep, until } from "./support/harness.ts";
import { wsServer } from "./support/ws.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any) => ({ name, args });
const always = { type: "stream", start: "always" };

/** A service that speaks Server-Sent Events: the test says what it sends, and when it hangs up. */
async function sseSite() {
	const state = { status: 200 };
	const open = new Set<http.ServerResponse>();
	const seen: Array<{ url: string; host: string; headers: http.IncomingHttpHeaders }> = [];
	const server = http.createServer((req, res) => {
		seen.push({ url: req.url ?? "", host: String(req.headers.host), headers: req.headers });
		if (req.url === "/plain") return void res.writeHead(200, { "content-type": "text/plain" }).end("just a page");
		if (req.url === "/moved") return void res.writeHead(302, { location: "/events" }).end();
		// Another host name for the same machine: to the source it is somewhere else.
		if (req.url === "/away") return void res.writeHead(302, { location: `http://localhost:${port()}/events` }).end();
		if (state.status !== 200) return void res.writeHead(state.status).end("no");
		res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
		// Come back quickly after a hang-up.
		res.write("retry: 30\n\n");
		open.add(res);
		res.on("close", () => open.delete(res));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = () => (server.address() as any).port;
	return {
		state,
		seen,
		open,
		base: `http://127.0.0.1:${port()}`,
		push: (text: string) => open.forEach((res) => res.write(text)),
		hangUp: () => open.forEach((res) => res.end()),
		close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
	};
}

test("stream: Server-Sent Events are read field by field, whatever the pieces they arrive in", () => {
	const got: any[] = [];
	const retries: number[] = [];
	const feed = sseParser((e) => got.push(e), (ms) => retries.push(ms));
	feed("\uFEFF: a comment\nretry: 250\n\ndata: one\n\n");
	feed("id: 7\r\nevent: upd");
	feed("ate\r\ndata: {\"a\":\r");
	feed("\ndata: 1}\r\n\r\n");
	feed("event: empty\n\n");
	feed("data:no space\rdata\r\rid: 8\ndata: last\n");
	feed("\n");
	assert.deepEqual(got, [
		{ event: "message", data: "one" },
		{ event: "update", data: '{"a":\n1}', id: "7" },
		// An event without data is not one; an id stays until another is given.
		{ event: "message", data: "no space\n", id: "7" },
		{ event: "message", data: "last", id: "8" },
	]);
	assert.deepEqual(retries, [250]);
	// An event too large to be worth a turn is left out whole; the next one is read as usual.
	got.length = 0;
	feed(`data: ${"x".repeat(200_000)}\ndata: ${"y".repeat(100_000)}\n\ndata: small\n\n`);
	assert.deepEqual(got, [{ event: "message", data: "small", id: "8" }]);
});

test("stream (SSE): every message is an event; a field, a pattern, only changes; a hang-up is connected to again from where it stopped", async (t) => {
	const web = await sseSite();
	t.after(() => web.close());
	const h = await harness({
		pine: {
			sources: {
				all: { ...always, url: `${web.base}/moved` },
				named: { ...always, url: `${web.base}/events?named`, event: "update", path: "data.state", changed: true, token: "sse-secret-token-1", tokenHeader: "x-api-key" },
				tagged: { ...always, url: `${web.base}/events?tagged`, match: "temp: ([0-9.]+)", token: "sse-secret-token-2" },
				few: { ...always, url: `${web.base}/events?few`, perMinute: 2 },
				page: { ...always, url: `${web.base}/plain` },
				away: { ...always, url: `${web.base}/away`, token: "not-for-other-hosts" },
			},
		},
		agents: { main: {} },
	});
	const events = (name: string): any[] => h.pine.bus.query({ topic: `source/${name}/#` }).sort((a: any, b: any) => a.id - b.id);
	const payloads = (name: string) => events(name).map((e: any) => e.payload);
	const info = (name: string) => h.pine.sources.list().find((s) => s.name === name)!;
	const live = ["all", "named", "tagged", "few"];
	await until(() => live.every((n) => /^connected since \d\d:\d\d:\d\d$/.test(info(n).status ?? "")) && web.open.size === 4, 5000, "the streams to be connected");
	assert.equal(h.pine.bus.query({ topic: "source/#" }).length, 0, "connecting is not an event");
	const asked = (q: string) => web.seen.findLast((r) => r.url === q)!.headers;
	assert.equal(asked("/events?named").accept, "text/event-stream");
	assert.equal(asked("/events?named")["x-api-key"], "sse-secret-token-1");
	assert.equal(asked("/events?tagged").authorization, "Bearer sse-secret-token-2");
	assert.equal(asked("/events?named")["last-event-id"], undefined);

	// One event in pieces, with a comment before it: everybody who takes it gets it once.
	web.push(': keep-alive\n\nid: 7\nevent: update\ndata: {"data":\ndata: {"state":"on"}}\n\n');
	await until(() => events("all").length === 1, 3000, "the first message");
	assert.deepEqual(payloads("all"), [{ value: { data: { state: "on" } }, event: "update", id: "7" }]);
	assert.equal(events("all")[0].trust, "untrusted");
	assert.equal(events("all")[0].topic, "source/all/message");
	// With "changed" the first value is the starting point, and the same value again is nothing.
	web.push('event: update\ndata: {"data":{"state":"on"}}\n\nevent: other\ndata: {"data":{"state":"never"}}\n\ndata: temp: 21.5 C\n\n');
	await until(() => events("tagged").length === 1, 3000, "what the pattern finds");
	// The id is the place in the stream: it stays the last one that was given.
	assert.deepEqual(payloads("tagged"), [{ value: "21.5", id: "7" }]);
	assert.deepEqual(payloads("named"), []);
	web.push('id: 9\nevent: update\ndata: {"data":{"state":"off"}}\n\n');
	await until(() => events("named").length === 1, 3000, "the changed value");
	assert.deepEqual(payloads("named"), [{ value: "off", event: "update", id: "9", previous: "on" }]);
	// A cap: two a minute get through, the rest are counted, and the next one that gets through says how many.
	assert.equal(events("few").length, 2);
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	t.mock.timers.tick(61_000);
	web.push("data: after a minute\n\n");
	await until(() => events("few").length === 3, 3000, "the next message through the cap");
	t.mock.timers.reset();
	assert.deepEqual(payloads("few")[2], { value: "after a minute", id: "9", dropped: 3 });

	// The service hangs up: connected to again after the pause it asked for, saying which event was the last.
	const before = web.seen.length;
	web.hangUp();
	await until(() => web.seen.slice(before).filter((r) => r.url.startsWith("/events")).length === 4 && web.open.size === 4 && live.every((n) => /^connected since/.test(info(n).status ?? "")), 5000, "the streams to be connected again");
	assert.deepEqual(web.seen.slice(before).filter((r) => /^\/(events|moved)/.test(r.url)).map((r) => r.headers["last-event-id"]), ["9", "9", "9", "9", "9"], "four streams, one of them by way of a redirect");
	assert.equal(events("all").filter((e: any) => /down|up/.test(e.topic)).length, 0, "a hang-up that is mended is not an event");

	// It stops answering: said once, after three attempts, with a status anyone can read. Then it is back.
	web.state.status = 503;
	web.hangUp();
	await until(() => live.every((n) => events(n).some((e: any) => e.topic.endsWith("/down"))), 8000, "down to be reported");
	assert.deepEqual(events("all").filter((e: any) => e.topic.endsWith("/down")).map((e: any) => e.payload), [{ url: `${web.base}/moved`, error: "it answered 503" }]);
	assert.match(info("all").status!, /^cannot connect since \d\d:\d\d:\d\d \(\d+ attempts\): it answered 503$/);
	assert.equal(info("all").running, true, "a source that cannot connect right now is still there");
	web.state.status = 200;
	await until(() => live.every((n) => events(n).some((e: any) => e.topic.endsWith("/up"))), 10_000, "up to be reported");
	assert.equal(events("all").filter((e: any) => /down|up/.test(e.topic)).length, 2);
	assert.match(info("all").status!, /^connected since/);

	// What is not a stream says so, and what sends on to another host is not followed there.
	assert.match(info("page").status!, /cannot connect since .*it does not answer with an event stream\. If it is a page or a value to look at again and again, that is an "http" source$/);
	assert.match(info("away").status!, /cannot connect since .*it sends on to another address, which is not the one that was confirmed/);
	assert.equal(web.seen.filter((r) => r.host.startsWith("localhost")).length, 0);
	const everything = JSON.stringify([h.pine.bus.query({}), h.pine.sources.list()]);
	for (const secret of ["sse-secret-token-1", "sse-secret-token-2", "not-for-other-hosts"]) assert.ok(!everything.includes(secret), "a token is in no event and no status line");
	await h.close();
});

test("stream (WebSocket): says hello with the token, reports what is sent, and connects again when the line drops", async (t) => {
	const ws = await wsServer({ accept: (req) => !String(req.url).startsWith("/closed") });
	t.after(() => ws.close());
	// Port 1 of the loopback: nothing listens there, and no other test's server can take it meanwhile.
	const dead = 1;
	const h = await harness({
		pine: {
			sources: {
				ha: { ...always, url: `${ws.url}/api/websocket`, hello: [{ type: "auth", access_token: "{{token}}" }, { id: 1, type: "subscribe_events", event_type: "state_changed" }], token: 'ha-long-lived-"token"', path: "event.state" },
				door: { ...always, url: `${ws.url}/raw`, match: "door (open|closed)", changed: true, hello: "LISTEN doors" },
				keyed: { ...always, url: `${ws.url}/keyed`, kind: "websocket", token: "ws-header-token-xyz" },
				shut: { ...always, url: `${ws.url}/closed` },
				gone: { ...always, url: `ws://127.0.0.1:${dead}/x` },
			},
		},
		agents: { main: {} },
	});
	const events = (name: string): any[] => h.pine.bus.query({ topic: `source/${name}/#` }).sort((a: any, b: any) => a.id - b.id);
	const info = (name: string) => h.pine.sources.list().find((s) => s.name === name)!;
	const conn = (p: string) => ws.conns.findLast((c) => c.url === p && c.open)!;
	await until(() => ["ha", "door", "keyed"].every((n) => /^connected since/.test(info(n).status ?? "")) && conn("/api/websocket")?.received.length === 2 && conn("/raw")?.received.length === 1, 5000, "the sockets to be open");
	// The token is put where hello says, written the way JSON writes it, and is then not sent as a header too.
	assert.deepEqual(conn("/api/websocket").received, [{ type: "auth", access_token: 'ha-long-lived-"token"' }, { id: 1, type: "subscribe_events", event_type: "state_changed" }]);
	assert.equal(conn("/api/websocket").headers.authorization, undefined);
	assert.deepEqual(conn("/raw").received, ["LISTEN doors"]);
	assert.equal(conn("/keyed").headers.authorization, "Bearer ws-header-token-xyz");

	conn("/api/websocket").send({ type: "auth_ok" });
	conn("/api/websocket").send({ type: "event", event: { state: "home", entity: "person.anna" } });
	conn("/raw").send("door closed");
	conn("/raw").send("window open");
	conn("/raw").send("door closed");
	conn("/keyed").send("x".repeat(9000));
	await until(() => events("ha").length === 1 && events("keyed").length === 1, 3000, "the messages");
	assert.deepEqual(events("ha")[0].payload, { value: "home" });
	assert.equal(events("keyed")[0].payload.value.length, 4001, "a long message is cut");
	conn("/raw").send("door open");
	await until(() => events("door").length === 1, 3000, "the door's change");
	assert.deepEqual(events("door")[0].payload, { value: "open", previous: "closed" });
	// A ping of the service is answered.
	conn("/keyed").ping();
	await until(() => conn("/keyed").pongs === 1, 2000, "the pong");

	// The service closes, another time the line just drops: connected to again, hello said again.
	conn("/api/websocket").close(1001);
	conn("/raw").drop();
	await until(() => ws.conns.filter((c) => c.url === "/api/websocket").length === 2 && ws.conns.filter((c) => c.url === "/raw").length === 2 && conn("/api/websocket")?.received.length === 2 && conn("/raw")?.received.length === 1, 5000, "the sockets to be open again");
	await until(() => /^connected since/.test(info("ha").status ?? ""), 2000, "the status");
	conn("/api/websocket").send({ type: "event", event: { state: "away" } });
	await until(() => events("ha").length === 2, 3000, "a message on the new connection");
	assert.equal(events("ha").filter((e: any) => /down|up/.test(e.topic)).length, 0);

	// One that is there but takes no WebSocket, and one where nothing listens: said in words, reported once.
	await until(() => events("shut").some((e: any) => e.topic.endsWith("/down")) && events("gone").some((e: any) => e.topic.endsWith("/down")), 8000, "down to be reported");
	assert.match(info("shut").status!, /^cannot connect since \d\d:\d\d:\d\d \(\d+ attempts\): it is there but did not accept the WebSocket: a wrong path, or it wants a token$/);
	assert.match(info("gone").status!, /^cannot connect since .*: ECONNREFUSED$/);
	assert.deepEqual(events("gone").map((e: any) => e.payload), [{ url: `ws://127.0.0.1:${dead}/x`, error: "ECONNREFUSED" }]);
	const everything = JSON.stringify([h.pine.bus.query({}), h.pine.sources.list()]);
	for (const secret of ["ha-long-lived", "ws-header-token-xyz"]) assert.ok(!everything.includes(secret), "a token is in no event and no status line");
	await h.close();
	// The server hears of a closed connection a moment later.
	await until(() => ws.live().length === 0, 3000, "the connections to be closed");
	assert.equal(ws.live().length, 0, "a stopped source lets go of its connections");
});

test("stream: an address that is not said to be local stays on the public internet", async (t) => {
	const name = "stream.test";
	const loopback = { address: "127.0.0.1", family: 4 };
	// WebSocket checks the name up front. The SSE guard looks it up when it connects.
	t.mock.method(dns.promises, "lookup", async (host: string) => {
		assert.equal(host, name);
		return [loopback];
	});
	const lookup: net.LookupFunction = (host, opts, cb) => {
		// Node also looks up 127.0.0.1 when the mock server starts.
		assert.ok(host === name || host === loopback.address);
		queueMicrotask(() => opts.all ? cb(null, [loopback]) : cb(null, loopback.address, loopback.family));
	};
	t.mock.method(dns, "lookup", lookup);
	const guard = publicOnlyAgent(2000);
	t.after(() => guard.close());
	// The socket itself: refused before anything is sent, with a sentence that says what to do.
	await assert.rejects(wire(`wss://${name}:8443/x`, { guard, signal: new AbortController().signal, onMessage: () => {} }), /leads to an address on your own network\. If that is meant, set the source up again with "local": true/);
	const h = await harness({
		pine: { sources: { sock: { ...always, url: `wss://${name}:8443/x`, token: "never-sent-token-1" }, sse: { ...always, url: `https://${name}:8443/events`, token: "never-sent-token-2" } } },
		agents: { main: {} },
	});
	t.after(() => h.close());
	const info = (n: string) => h.pine.sources.list().find((s) => s.name === n)!;
	await until(() => /^cannot connect/.test(info("sock").status ?? "") && /^cannot connect/.test(info("sse").status ?? ""), 5000, "the refusals");
	assert.match(info("sock").status!, /leads to an address on your own network\. If that is meant, set the source up again with "local": true$/);
	assert.match(info("sse").status!, /the address leads into your own network\. If that is meant, set the source up again with "local": true$/);
});

test("stream by asking: the type says what it will do, refuses what cannot work, and the token is typed into pine", async (t) => {
	const ws = await wsServer();
	t.after(() => ws.close());
	const h = await harness({ agents: { main: {} } });
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		const r = e.payload as any;
		asked.push(r);
		h.pine.approvals.decide(r.id, true, "test", false, r.inputs?.length ? { token: "typed-by-the-owner-456" } : undefined);
	});
	const add = (name: string, options: any, more: any = {}) => call("add_source", { name, type: "stream", description: "x", options, ...more });
	const hello = [{ type: "auth", access_token: "{{token}}" }, { id: 1, type: "subscribe_events" }];
	const r = await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{
				tools: [
					add("a", { url: "not an address" }),
					add("b", { url: "ftp://example.com/x" }),
					add("c", { url: "wss://user:pw@example.com/x" }),
					add("d", { url: "wss://example.com/x", kind: "sse" }),
					add("e", { url: "http://example.com/events" }),
					add("f", { url: "ws://example.com/socket" }),
					add("g", { url: "https://example.com/events", hello: "hi" }),
					add("i", { url: "wss://example.com/x", event: "update" }),
					add("j", { url: "wss://example.com/x", match: "(" }),
					add("k", { url: "wss://example.com/x", perMinute: 0 }),
					add("l", { url: "wss://example.com/x", headers: { Cookie: "a=b" } }),
					add("m", { url: "wss://example.com/x", hello: [1] }),
				],
			},
			{ tools: [add("home", { url: `${ws.url}/api/websocket`, hello, path: "event.data.new_state.state", changed: true }, { ask: ["token"] })] },
		]),
		...owner,
	});
	const refused = h.toolResults(h.mock.state.requests[1]);
	const expected = [
		/is not an address\. A stream's looks like https:\/\/ntfy\.sh\/mytopic\/sse or wss:\/\/example\.com\/socket/,
		/must start with https:\/\/, http:\/\/, wss:\/\/ or ws:\/\//,
		/user name or password in it is not taken/,
		/Server-Sent Events come from an https:\/\/ address/,
		/an address that is not on your own network must be https:\/\//,
		/an address that is not on your own network must be wss:\/\//,
		/"hello" is for a WebSocket/,
		/"event" is for Server-Sent Events/,
		/"match" is not a regular expression/,
		/"perMinute" is a number from 1 to 600/,
		/the header Cookie carries a secret: leave it out, name "token" in "ask" and give "tokenHeader": "cookie"/,
		/"hello" is one message or a list of messages/,
	];
	for (const [i, re] of expected.entries()) assert.match(refused[i], re);
	assert.equal(r.status, "done");
	assert.equal(asked.length, 1, "what cannot work is answered before the owner is asked anything");
	assert.match(asked[0].summary, /add event source "home" \(stream\)/);
	assert.ok(asked[0].summary.includes(`It will: stay connected to ${ws.url}/api/websocket (an address on your own network or this computer) over a WebSocket; send it 2 messages after connecting: [{"type":"auth","access_token":"{{token}}"},{"id":1,"type":"subscribe_events"}]; report the field event.data.new_state.state of each message whose value differs from the last one, at most 30 a minute.`), asked[0].summary);
	assert.deepEqual(asked[0].inputs.map((i: any) => i.name), ["token"]);
	assert.match(h.toolResults().at(-1)!, /Added the event source "home" \(stream\)\. It reports what the service sends from now on; nothing that was sent before\./);
	const entry = JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8")).sources.home;
	assert.equal(entry.token, "${PINE_SOURCE_HOME_MAIN_TOKEN}");
	assert.equal(entry.kind, "websocket");
	assert.ok(!JSON.stringify(h.mock.state.requests).includes("typed-by-the-owner-456"), "the token never passes a model");
	// Nobody is subscribed, so nothing is connected yet: a source costs nothing until somebody listens.
	await sleep(150);
	assert.equal(ws.conns.length, 0);
	await h.pine.sources.subscribe("main", "home", { note: "Tell the owner who came home." });
	await until(() => ws.conns[0]?.received.length === 2, 4000, "hello, with the token the owner typed");
	assert.deepEqual(ws.conns[0].received[0], { type: "auth", access_token: "typed-by-the-owner-456" });
	await h.close();
});

/** Opens the control API's event stream and collects its raw frames: an EventSource would carry an id over to frames without one. */
async function rawStream(h: Awaited<ReturnType<typeof harness>>, query: string, signal: AbortSignal, headers: Record<string, string> = {}) {
	const got: Array<{ id?: string; topic: string }> = [];
	const comments: string[] = [];
	const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/events/stream?${query}`, { headers: { authorization: `Bearer ${h.pine.token}`, ...headers }, signal });
	assert.equal(res.status, 200);
	void (async () => {
		let text = "";
		const decoder = new TextDecoder();
		for await (const chunk of res.body!) {
			text += decoder.decode(chunk as Uint8Array, { stream: true });
			for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
				const frame = text.slice(0, end);
				text = text.slice(end + 2);
				const data = /^data: (.*)$/m.exec(frame);
				if (data) got.push({ id: /^id: (.*)$/m.exec(frame)?.[1], topic: JSON.parse(data[1]).topic });
				else comments.push(frame);
			}
		}
	})().catch(() => {});
	return { got, comments };
}

test("the control API's event stream without a cursor sends the frames it always did, which the TUI client reads", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const abort = new AbortController();
	const raw = await rawStream(h, "topic=%23", abort.signal);
	const seen: string[] = [];
	const client = new Client(`http://127.0.0.1:${h.pine.http!.port}`, h.pine.token);
	let connected = false;
	const stop = client.subscribe((e) => void (e.topic.startsWith("old/") && seen.push(`${e.topic}:${e.id}`)), (up) => void (connected = up));
	await until(() => connected, 4000, "the client to connect");
	const stored = h.pine.bus.publish("old/stored", 1);
	h.pine.bus.publish("old/typing", 2, { persist: false });
	await until(() => seen.length === 2 && raw.got.filter((e) => e.topic.startsWith("old/")).length === 2, 4000, "both events");
	assert.deepEqual(seen, [`old/stored:${stored.id}`, "old/typing:0"]);
	assert.deepEqual(raw.got.filter((e) => e.topic.startsWith("old/")), [{ id: undefined, topic: "old/stored" }, { id: undefined, topic: "old/typing" }], "no id: line unless asked for");
	stop();
	abort.abort();
	await h.close();
});

test("the control API's event stream resumes from an id: stored events are replayed past any noise, then the live ones, none twice", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const { bus } = h.pine;
	const abort = new AbortController();
	const open = async (query: string, headers: Record<string, string> = {}) => (await rawStream(h, `topic=%2B/door${query}`, abort.signal, headers)).got;
	// A pattern that starts with a wildcard narrows nothing in the store: the replay reads past every other event.
	const first = bus.publish("front/door", 1);
	for (let i = 0; i < 30; i++) bus.publish("noise/n", i);
	const second = bus.publish("back/door", 2);
	const third = bus.publish("front/door", 3);
	const bad = await fetch(`http://127.0.0.1:${h.pine.http!.port}/events/stream?after=x`, { headers: { authorization: `Bearer ${h.pine.token}` } });
	assert.equal(bad.status, 400);
	assert.match(((await bad.json()) as { error: string }).error, /after must be an event id/);

	const after = await open(`&after=${first.id}`);
	const header = await open("", { "last-event-id": String(first.id) });
	const both = await open(`&after=${second.id}`, { "last-event-id": String(first.id) });
	const ahead = await open(`&after=${third.id + 1000}`);
	const live = await open("&ids=1");
	const stored = await open("&persisted=true");
	await until(() => after.length === 2 && header.length === 2 && both.length === 1, 4000, "the replay");
	const fourth = bus.publish("side/door", 4);
	bus.publish("side/door", "typing", { persist: false });
	await until(() => after.length === 4 && live.length === 2 && stored.length === 1 && ahead.length === 2, 4000, "the live events");

	const ids = (got: typeof after) => got.map((e) => e.id ?? "-");
	assert.deepEqual(ids(after), [second.id, third.id, fourth.id].map(String).concat("-"));
	assert.deepEqual(ids(header), ids(after), "Last-Event-ID resumes like after=");
	assert.deepEqual(ids(both), [third.id, fourth.id].map(String).concat("-"), "after= wins over Last-Event-ID");
	assert.deepEqual(ids(ahead), [String(fourth.id), "-"], "an id past the newest event still gets what comes next");
	assert.deepEqual(ids(live), [String(fourth.id), "-"], "ids=1: a stored event has an id, a streamed one none");
	assert.deepEqual(stored, [{ id: undefined, topic: "side/door" }], "persisted=true leaves out what is not stored");

	// Trailing `#` matches the parent topic itself (`a/#` matches `a`) on replay too.
	const parent = bus.publish("a", 1);
	const child = bus.publish("a/b", 2);
	const hash = await rawStream(h, `topic=a/%23&after=${fourth.id}`, abort.signal);
	await until(() => hash.got.length === 2, 4000, "a/# replay");
	assert.deepEqual(hash.got, [{ id: String(parent.id), topic: "a" }, { id: String(child.id), topic: "a/b" }]);
	assert.deepEqual(hash.comments, [": connected"]);

	// Events after the id were pruned: the client is told, then gets what is left.
	bus.prune(-60_000);
	const kept = bus.publish("a/c", 3);
	const pruned = await rawStream(h, `topic=a/%23&after=${parent.id}`, abort.signal);
	await until(() => pruned.got.length === 1, 4000, "the replay after a prune");
	assert.deepEqual(pruned.comments, [": connected", ": gap"]);
	assert.deepEqual(pruned.got, [{ id: String(kept.id), topic: "a/c" }]);
	abort.abort();
	await h.close();
});

test("a long replay goes out page by page as the client reads it, while new events keep coming, each once and in order", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const { bus } = h.pine;
	const start = bus.publish("x/start", 0).id;
	const want: number[] = [];
	const big = "x".repeat(16_000);
	// A pattern that starts with a wildcard reads every row; the long run of other events makes whole pages without a match.
	for (let i = 0; i < 600; i++) {
		const e = bus.publish(i % 3 === 0 ? "a/kept" : "y/other", i % 3 === 0 ? big : i);
		if (e.topic === "a/kept") want.push(e.id);
		if (i === 300) for (let j = 0; j < 1200; j++) bus.publish("y/other", j);
	}
	// The client reads nothing at first: the replay fills the socket and waits, and live events come meanwhile.
	const frames: string[] = [];
	const res = await new Promise<http.IncomingMessage>((resolve) =>
		http.get(`http://127.0.0.1:${h.pine.http!.port}/events/stream?topic=%2B/kept&after=${start}`, { headers: { authorization: `Bearer ${h.pine.token}` } }, resolve),
	);
	res.pause();
	for (let i = 0; i < 200; i++) {
		want.push(bus.publish("a/kept", `live ${i}`).id);
		bus.publish("a/kept", "typing", { persist: false });
	}
	await bus.drain();
	let text = "";
	res.setEncoding("utf8");
	res.on("data", (chunk: string) => {
		text += chunk;
		for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
			frames.push(text.slice(0, end));
			text = text.slice(end + 2);
		}
	});
	res.resume();
	const ids = () => frames.flatMap((f) => /^id: (\d+)$/m.exec(f)?.[1] ?? []).map(Number);
	await until(() => ids().length >= want.length, 8000, "every stored event");
	assert.deepEqual(ids(), want, "every event once, oldest first");
	await until(() => frames.filter((f) => f.startsWith("data: ")).length === 200, 4000, "the streamed text");
	assert.ok(frames.filter((f) => f.startsWith("data: ")).every((f) => JSON.parse(f.slice(6)).payload === "typing"), "what is not stored comes too, held until the replay is done");
	res.destroy();
	await h.close();
});
