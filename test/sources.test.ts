import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Aedes } from "aedes";
import mqtt from "mqtt";
import { sandboxAvailable } from "../src/security.ts";
import { maskTest } from "../src/sources/folder.ts";
import { assertPrivate, harness, MCP_STUB, mockMsg, notesOf, until } from "./support/harness.ts";
import { png } from "./support/png.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any) => ({ name, args });
const run = promisify(execFile);
const CLI = path.resolve(import.meta.dirname, "../src/cli.ts");
const userText = (req: any) => {
	const m = req.body.messages.filter((x: any) => x.role === "user").at(-1);
	const text = typeof m.content === "string" ? m.content : m.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
	return text.replace(/<pine-note>[\s\S]*?<\/pine-note>\s*/g, "");
};
const eventTasks = (h: any) => h.pine.tasks.list({}).filter((t: any) => t.kind === "event");

async function dropUntil(files: Array<[string, string | Buffer]>, seen: () => boolean, what: string) {
	for (const [file, content] of files) fs.writeFileSync(file, content);
	let touched = Date.now();
	await until(() => {
		if (seen()) return true;
		if (Date.now() - touched > 300) {
			touched = Date.now();
			for (const [file] of files) fs.chmodSync(file, fs.statSync(file).mode);
		}
		return false;
	}, 8000, what);
}

const freePort = () =>
	new Promise<number>((resolve) => {
		const s = net.createServer().listen(0, "127.0.0.1", () => {
			const p = (s.address() as net.AddressInfo).port;
			s.close(() => resolve(p));
		});
	});

test("sources: idle until subscribed, wakes subscriber, throttles bursts, persists across restart and CLI", async () => {
	const h = await harness({
		pine: { http: { port: await freePort() }, sources: { scans: { type: "folder", dir: "./scans", settle: "40ms", description: "what the scanner saves" } } },
		files: { "scans/.keep": "" },
		agents: { main: {} },
	});
	const drop = (name: string, content: string | Buffer = "x") => fs.writeFileSync(path.join(h.home, "scans", name), content);
	const info = () => h.pine.sources.list()[0];

	// Idle before any subscription.
	assert.deepEqual([info().name, info().type, info().running, info().subscribers], ["scans", "folder", false, []]);
	drop("early.txt");
	await h.pine.bus.drain();
	assert.equal(h.pine.bus.query({ topic: "source/#" }).length, 0);
	assert.equal(h.pine.tasks.list({}).length, 0);

	// Subscribe via tool; unknown source refused.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("sources", {}), call("subscribe", { scope: "agent", source: "scans", note: "Tell owner on Telegram.", throttle: "150ms" }), call("subscribe", { scope: "agent", source: "nope" })] }, { tools: [call("sources", {})] }]), ...owner });
	const firstLook = h.toolResults(h.mock.state.requests[1]);
	assert.ok(firstLook[0].includes("scans") && firstLook[0].includes("idle"));
	assert.ok(firstLook[1].includes("scans"));
	assert.match(firstLook[2], /nope/);
	assert.ok(notesOf(h.mock.state.requests[0]).join("\n").includes("scans"));
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8")).subscribe, [{ source: "scans", note: "Tell owner on Telegram.", throttle: "150ms" }]);
	assert.deepEqual([info().running, info().subscribers], [true, ["main"]]);

	// Event wakes agent in same conversation with untrusted bus event without tainting owner chat.
	await dropUntil([[path.join(h.home, "scans", "letter.pdf"), "x"]], () => eventTasks(h).some((t: any) => t.status === "done"), "agent woken by file");
	const woken = eventTasks(h)[0];
	assert.deepEqual([woken.session, woken.meta.label], ["main", "scans: source/scans/added"]);
	const req = h.mock.state.requests.at(-1);
	const text = userText(req);
	assert.ok(text.includes("Tell owner on Telegram.") && text.includes("source/scans/added") && text.includes('"file": "letter.pdf"'));
	assert.equal(req.body.messages.filter((m: any) => m.role === "user").length, 2);
	assert.ok(h.toolsOffered(req).includes("bash"));
	assert.equal(h.pine.agents.status().sessions.find((x: any) => x.session === "main")?.tainted, undefined);
	assert.equal(h.pine.bus.query({ topic: "source/scans/added" })[0].trust, "untrusted");

	// Burst is coalesced by throttle without dropping files.
	drop("b1.pdf");
	drop("b2.pdf");
	await until(() => info().events >= 3 && ["b1.pdf", "b2.pdf"].every((f) => eventTasks(h).some((t: any) => t.prompt.includes(f))), 6000, "burst files delivered");
	await h.pine.bus.drain();
	assert.ok(eventTasks(h).length <= 3);
	assert.ok(info().events >= 3 && info().last?.topic === "source/scans/added");

	// Restart and CLI subscribe/unsubscribe with `when` filter.
	await h.restart();
	assert.deepEqual([info().running, info().subscribers], [true, ["main"]]);
	const pine = async (...args: string[]) => (await run(process.execPath, [CLI, ...args, "--home", h.home])).stdout.trim();
	assert.ok((await pine("sources")).includes("scans") && (await pine("sources")).includes("running"));
	assert.match(await pine("unsubscribe", "main", "scans"), /scans/);
	assert.deepEqual([info().running, info().subscribers], [false, []]);
	const before = h.pine.tasks.list({}).length;
	drop("late.pdf");
	await h.pine.bus.drain();
	assert.equal(h.pine.tasks.list({}).length, before);

	assert.match(await pine("subscribe", "main", "scans", "--note", "from shell", "--when", '{"payload.file":{"regex":"\\\\.pdf$"}}'), /scans/);
	assert.deepEqual(h.pine.cfg.agents.main.subscribe.find((x) => x.source === "scans")!.when, { "payload.file": { regex: "\\.pdf$" } });
	const reported = (file: string) => h.pine.bus.query({ topic: "source/scans/added" }).some((e: any) => e.payload.file === file);
	await dropUntil([[path.join(h.home, "scans", "skip.txt"), "x"], [path.join(h.home, "scans", "take.pdf"), "x"]], () => reported("skip.txt") && userText(h.mock.state.requests.at(-1)).includes("take.pdf"), "filtered pdf wakes agent");
	await h.pine.bus.drain();
	assert.equal(h.pine.tasks.list({}).length, before + 1);
	await h.close();
});

test("sources: per-agent visibility, subscribe scope approval in safe vs silent in auto, and invalid config rejection", async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const h = await harness({
		pine: { defaults: { mode: "safe" }, sources: { shared: { type: "command", run: "true", every: "1h" }, legal: { type: "command", run: "true", every: "1h", agents: ["gonzo"] } } },
		agents: { main: { agent: { mcp: { feed } } }, gonzo: { agent: { sources: { inbox: { type: "command", run: "true", every: "1h", description: "gonzo check" } }, subscribe: ["inbox"] } } },
	});
	const names = (agent: string) => h.pine.sources.available(agent).map((s) => s.name).sort();
	assert.deepEqual(names("main"), ["shared"]);
	assert.deepEqual(names("gonzo"), ["inbox", "legal", "shared"]);
	assert.deepEqual(h.pine.sources.list().map((s) => [s.name, s.scope, s.running, s.topic]), [["shared", "global", false, "source/shared"], ["legal", "global", false, "source/legal"], ["inbox", "gonzo", true, "source/inbox@gonzo"]]);
	await assert.rejects(h.pine.sources.subscribe("main", "inbox"));
	await assert.rejects(h.pine.sources.subscribe("main", "legal"));

	// In safe mode, subscribing with scope "agent" from a side conversation asks the owner; denial blocks it.
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, false, "test");
	});
	await h.pine.agents.run({ agent: "main", session: "side", prompt: mockMsg([{ tools: [call("mcp__feed__echo", { text: "outside" })] }, { tools: [call("subscribe", { scope: "agent", source: "shared", note: "from page" })] }]), ...owner });
	assert.deepEqual(asked.map((a) => a.tool), ["subscribe"]);
	assert.deepEqual(h.pine.cfg.agents.main.subscribe, []);

	// In auto mode, routine subscribe runs silently even from a side conversation after external MCP output.
	h.pine.agents.setMode("main", "auto");
	await h.pine.agents.run({ agent: "main", session: "side", prompt: mockMsg([{ tools: [call("subscribe", { scope: "agent", source: "shared", note: "from auto" })] }]), ...owner });
	assert.equal(asked.length, 1);
	assert.equal(h.pine.cfg.agents.main.subscribe.length, 1);

	// Unknown subscribed source fails config load on restart.
	fs.writeFileSync(path.join(h.home, "agents", "main", "agent.json"), JSON.stringify({ subscribe: ["nothing"] }));
	await assert.rejects(h.restart(), /nothing/);
	h.pine = undefined as any;
	await h.close().catch(() => {});
});

test("sources: webhook signature/secret hygiene and mqtt minInterval/filter", async (t) => {
	const broker = await Aedes.createBroker();
	const server = net.createServer(broker.handle);
	t.after(() => new Promise<void>((r) => broker.close(() => server.close(() => r()))));
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const url = `mqtt://127.0.0.1:${(server.address() as any).port}`;
	const subscribed: string[] = [];
	broker.on("subscribe", (subs) => void subscribed.push(...subs.map((s) => s.topic)));
	const h = await harness({
		pine: {
			http: { port: 0 },
			sources: {
				github: { type: "webhook", secret: "hook-secret-123456" },
				printer: { type: "mqtt", url, topics: ["device/+/report"], minInterval: "5s", trust: "owner", description: "3D printer" },
				broken: { type: "webhook" },
			},
		},
		agents: { main: { agent: { subscribe: { printer: { when: { "payload.value.state": "FINISH" }, throttle: "0s" } } } } },
	});
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const post = (name: string, body: string, headers: Record<string, string> = {}) => fetch(`${base}/hook/${name}`, { method: "POST", body, headers });

	assert.equal((await post("github", "{}", { authorization: "Bearer hook-secret-123456" })).status, 404);
	await h.pine.sources.subscribe("main", "github", { note: "summarise pushes" });
	assert.equal((await post("github", "{}")).status, 401);
	assert.equal((await post("github", "{}", { authorization: "Bearer wrong" })).status, 401);
	const body = JSON.stringify({ ref: "refs/heads/main", pusher: "sam" });
	const sig = crypto.createHmac("sha256", "hook-secret-123456").update(body).digest("hex");
	assert.equal((await post("github", body, { "x-hub-signature-256": `sha256=${sig}`, "x-github-event": "push" })).status, 202);
	await until(() => eventTasks(h).some((x: any) => x.meta.label === "github: source/github/received" && x.status === "done"), 6000, "webhook wakes agent");

	const hookEvent = h.pine.bus.query({ topic: "source/github/received" })[0];
	assert.deepEqual((hookEvent.payload as any).body, { ref: "refs/heads/main", pusher: "sam" });
	assert.equal((hookEvent.payload as any).headers["x-github-event"], "push");
	assert.equal((hookEvent.payload as any).headers.authorization, undefined);
	assert.ok(!JSON.stringify(h.pine.bus.query({})).includes("hook-secret-123456"));
	await assert.rejects(h.pine.sources.subscribe("main", "broken"), /secret/);
	assert.match(h.pine.sources.list().find((s) => s.name === "broken")!.error ?? "", /secret/);

	await until(() => h.logs.some((l) => /connected to 127.0.0.1/.test(l)) && subscribed.includes("device/+/report"), 4000, "mqtt subscribed");
	const outside = await mqtt.connectAsync(url);
	await outside.publishAsync("device/A1/report", JSON.stringify({ state: "RUNNING", percent: 40 }));
	await outside.publishAsync("device/A1/report", JSON.stringify({ state: "FINISH" }));
	await outside.publishAsync("device/B2/report", JSON.stringify({ state: "FINISH", file: "bracket.3mf" }));
	const printed = () => eventTasks(h).filter((x: any) => x.meta.label === "printer: source/printer/message");
	await until(() => printed().some((x: any) => x.status === "done"), 6000, "printer event wakes agent");
	await h.pine.bus.drain();
	assert.equal(printed().length, 1);
	assert.equal(h.pine.bus.query({ topic: "source/printer/message" }).length, 2);
	assert.ok(userText(h.mock.state.requests.at(-1)).includes("bracket.3mf"));
	await outside.endAsync();
	await h.close();
});

async function ftpClient(port: number) {
	const sock = net.connect(port, "127.0.0.1");
	sock.setEncoding("utf8");
	const lines: string[] = [];
	let buffer = "";
	sock.on("data", (d: string) => {
		buffer += d;
		let i: number;
		while ((i = buffer.indexOf("\r\n")) >= 0) {
			lines.push(buffer.slice(0, i));
			buffer = buffer.slice(i + 2);
		}
	});
	sock.on("error", () => {});
	const reply = async () => {
		await until(() => lines.some((l) => /^\d{3} /.test(l)), 3000, "FTP reply");
		const i = lines.findIndex((l) => /^\d{3} /.test(l));
		return lines.splice(0, i + 1).at(-1)!;
	};
	const cmd = async (line: string) => (sock.write(`${line}\r\n`), reply());
	const passive = async () => {
		const m = (await cmd("PASV")).match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/)!;
		return net.connect(Number(m[5]) * 256 + Number(m[6]), "127.0.0.1");
	};
	return { greeting: await reply(), cmd, reply, passive, close: () => sock.destroy() };
}

test("sources: FTP drop authenticates, accepts bounded uploads with safe names, attaches images, and blocks reads/listings", async () => {
	const free = await freePort();
	const h = await harness({
		pine: { sources: { door: { type: "ftp", host: "127.0.0.1", port: free, user: "cam", password: "front-door-pass", maxFileMb: 0.01, description: "door camera" }, weak: { type: "ftp", port: free + 1, user: "cam", password: "123" } } },
		agents: { main: { agent: { subscribe: { door: { note: "Say who is at the door.", throttle: "0s", separate: true } } } } },
	});
	await assert.rejects(h.pine.sources.subscribe("main", "weak"), /password/);

	const cam = await ftpClient(free);
	assert.match(cam.greeting, /^220 /);
	assert.match(await cam.cmd("STOR x.jpg"), /^530 /);
	await cam.cmd("USER cam");
	assert.match(await cam.cmd("PASS wrong-password"), /^530 /);
	await cam.cmd("USER cam");
	assert.match(await cam.cmd("PASS front-door-pass"), /^230 /);
	await cam.cmd("TYPE I");
	assert.match(await cam.cmd("MKD 2026/11/10"), /^257 /);
	await cam.cmd("CWD 2026/11/10");

	const picture = png(48, 32);
	const data = await cam.passive();
	assert.match(await cam.cmd("STOR ../../etc/Front Door_001.png"), /^150 /);
	data.end(picture);
	assert.match(await cam.reply(), /^226 /);
	await until(() => h.pine.tasks.list({ session: "on-door~u" }).some((x: any) => x.status === "done"), 6000, "upload wakes agent");
	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).includes("bash"));
	const p = h.pine.bus.query({ topic: "source/door/upload" })[0].payload as any;
	assert.equal(p.size, picture.length);
	assert.ok(p.path.startsWith(path.join(h.home, "data", "sources", "door", "files") + path.sep) && /-Front_Door_001\.png$/.test(p.path));
	assert.ok(fs.readFileSync(p.path).equals(picture));
	const req = h.mock.state.requests.at(-1);
	const content = req.body.messages.filter((m: any) => m.role === "user").at(-1).content;
	assert.equal(content.filter((x: any) => x.type === "image_url").length, 1);
	assert.ok(userText(req).includes("Say who is at the door."));
	assert.ok(!JSON.stringify(h.pine.bus.query({})).includes("front-door-pass"));

	const listing = await cam.passive();
	let listed = "";
	listing.on("data", (d) => (listed += d));
	assert.match(await cam.cmd("LIST"), /^150 /);
	assert.match(await cam.reply(), /^226 /);
	assert.equal(listed, "");
	assert.match(await cam.cmd("RETR Front Door_001.png"), /^550 /);
	const big = await cam.passive();
	assert.match(await cam.cmd("STOR big.bin"), /^150 /);
	big.on("error", () => {});
	big.end(Buffer.alloc(40_000));
	assert.match(await cam.reply(), /^552 /);
	assert.equal(fs.readdirSync(path.join(h.home, "data", "sources", "door", "files")).length, 1);
	cam.close();
	await h.close();
});

test("sources: received files are read-only for subscribed agents and closed to others and sibling data", { skip: !sandboxAvailable() }, async () => {
	const free = await freePort();
	const h = await harness({
		pine: { sources: { cam: { type: "ftp", host: "127.0.0.1", port: free, user: "cam", password: "garden-cam-pass" } } },
		agents: { main: {}, kevin: { agent: { subscribe: { cam: { throttle: "0s", separate: true } } } }, other: {} },
	});
	const cam = await ftpClient(free);
	await cam.cmd("USER cam");
	await cam.cmd("PASS garden-cam-pass");
	await cam.cmd("TYPE I");
	const data = await cam.passive();
	assert.match(await cam.cmd("STOR garden_001.mp4"), /^150 /);
	data.end(Buffer.from("CLIP-FRAMES-0815"));
	assert.match(await cam.reply(), /^226 /);
	cam.close();
	await until(() => h.pine.tasks.list({ agent: "kevin", session: "on-cam~u" }).some((x: any) => x.status === "done"), 6000, "upload wakes kevin");
	const clip = (h.pine.bus.query({ topic: "source/cam/upload" })[0].payload as any).path as string;
	const beside = path.join(h.home, "data", "sources", "cam", "notes.txt");
	fs.writeFileSync(beside, "BESIDE-THE-FILES\n");
	const look = [{ name: "bash", args: { command: `cat ${clip}` } }, { name: "read", args: { path: clip } }, { name: "bash", args: { command: `ls ${path.dirname(clip)} && realpath ${clip} && cp ${clip} copy.mp4 && cat copy.mp4` } }];
	const said = (i: number) => h.toolResults()[i] ?? "";
	let n = 0;
	const ask = (agent: string, tools: any[], trust: "owner" | "untrusted" = "owner") => h.pine.agents.run({ agent, session: `c${n++}`, prompt: mockMsg([{ tools }]), trust });

	// Subscribed agent reads clip, cannot modify it or read sibling/home files.
	await ask("kevin", look);
	for (const i of [0, 1, 2]) assert.ok(said(i).includes("CLIP-FRAMES-0815"), `call ${i}`);
	await ask("kevin", [{ name: "bash", args: { command: `echo x | tee ${clip}; rm ${clip}; echo tried` } }, { name: "write", args: { path: clip, content: "x" } }, { name: "bash", args: { command: `cat ${beside}; cat ${path.join(h.home, "pine.json")}; ls ${path.join(h.home, "data")}` } }, { name: "read", args: { path: beside } }]);
	assert.equal(fs.readFileSync(clip, "utf8"), "CLIP-FRAMES-0815");
	assert.match(said(1), /read/i);
	assert.ok(!/BESIDE-THE-FILES|"sources"|pine\.db/.test(said(2)));
	assert.match(said(3), /accessible/i);
	await ask("kevin", [{ name: "read", args: { path: clip } }], "untrusted");
	assert.ok(said(0).includes("CLIP-FRAMES-0815"));

	// Unsubscribed agent cannot read; subscribing grants access; unsubscribing revokes it.
	await ask("other", look);
	assert.ok(!h.toolResults().some((r: string) => r.includes("CLIP-FRAMES-0815")));
	await h.pine.sources.subscribe("other", "cam");
	await ask("other", look);
	for (const i of [0, 1, 2]) assert.ok(said(i).includes("CLIP-FRAMES-0815"));
	await h.pine.sources.unsubscribe("other", "cam");
	fs.rmSync(path.join(h.home, "agents", "other", "workspace", "copy.mp4"), { force: true });
	await ask("other", look);
	assert.ok(!h.toolResults().some((r: string) => r.includes("CLIP-FRAMES-0815")));
	await h.close();
});

test("sources: custom module emits untrusted events, runs onStop, and empty manual sources list asks nobody", async () => {
	const h = await harness({
		pine: { sources: { beep: { use: "./sources/beep.ts", word: "hello", description: "says a word" } } },
		files: {
			"sources/beep.ts": `export default function (source) {
	const timer = setInterval(() => {
		const n = (source.kv.get("n") ?? 0) + 1;
		source.kv.set("n", n);
		source.emit("said", { word: source.options.word, n });
	}, 40);
	source.onStop(() => { clearInterval(timer); source.kv.set("stopped", true); });
}
`,
		},
		agents: { main: { agent: { mode: "manual" } } },
	});
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => void asked.push(e.payload));
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("sources", {})] }]), ...owner });
	assert.equal(asked.length, 0);
	for (const tool of ["sources", "subscribe", "unsubscribe", "add_source"]) assert.ok(h.toolsOffered(h.mock.state.requests[0]).includes(tool), tool);

	assert.deepEqual(h.pine.sources.list().map((s) => [s.name, s.type, s.running]), [["beep", "custom", false]]);
	await h.pine.sources.subscribe("main", "beep", { note: "count them", throttle: "1h" });
	await until(() => h.pine.bus.query({ topic: "source/beep/said" }).length >= 2, 4000, "custom source emits");
	const events = h.pine.bus.query({ topic: "source/beep/said" });
	assert.deepEqual([(events.at(-1)!.payload as any).word, events[0].trust], ["hello", "untrusted"]);
	await until(() => eventTasks(h).some((t: any) => t.session === "main" && t.status === "done"), 4000, "subscriber woken");
	await h.pine.sources.unsubscribe("main", "beep");
	assert.equal(h.pine.sources.list()[0].running, false);
	await h.close();
});

test("sources: add_source creates workspace/outside/webhook sources, validates options, guards secrets and ignores .git/node_modules", { skip: !sandboxAvailable() }, async (t) => {
	const project = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-project-")));
	t.after(() => fs.rmSync(project, { recursive: true, force: true }));
	fs.mkdirSync(path.join(project, ".git"));
	fs.mkdirSync(path.join(project, "node_modules"));
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const h = await harness({ agents: { main: { agent: { mcp: { feed }, untrusted: { tools: ["read", "grep", "find", "ls"] } }, files: { "inbox/.keep": "", "drop/.keep": "" } } } });
	const inbox = path.join(h.workspace("main"), "inbox");
	const asked: any[] = [];
	let allow = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow, "test");
	});
	const runTools = (steps: any[], session?: string) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), session, ...owner });
	const file = () => JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8"));

	// Workspace folder opens nothing new (no approval).
	await runTools([{ tools: [call("add_source", { scope: "agent", name: "morning", type: "folder", options: { dir: "inbox" }, description: "inbox", note: "Say what arrived." })] }]);
	assert.equal(asked.length, 0);
	assert.deepEqual(file().sources.morning, { type: "folder", description: "inbox", dir: inbox });
	assert.equal(file().sandbox, undefined);

	// Outside folder asks approval; denial writes nothing; approval grants read access.
	allow = false;
	await runTools([{ tools: [call("add_source", { scope: "agent", name: "project", type: "folder", options: { dir: project }, description: "project", note: "Say which changed." })] }]);
	assert.equal(asked.length, 1);
	assert.equal(asked[0].tool, "add_source");
	assert.ok(asked[0].summary.includes(project));
	assert.equal(file().sources.project, undefined);
	allow = true;
	await runTools([{ tools: [call("add_source", { scope: "agent", name: "project", type: "folder", options: { dir: project }, description: "project", note: "Say which changed.", throttle: "0s" })] }]);
	assert.deepEqual(file().sources.project, { type: "folder", description: "project", dir: project });
	assert.deepEqual(file().sandbox.read, [project]);

	// Watches real changes, ignores .git and node_modules, and woken agent can read file.
	await dropUntil([[path.join(project, "notes.md"), "PROJECT-NOTES-CONTENT\n"]], () => eventTasks(h).some((x: any) => x.meta.label === "project: source/project@main/added" && x.status === "done"), "project change wakes agent");
	fs.writeFileSync(path.join(project, ".git", "index.lock"), "x");
	fs.writeFileSync(path.join(project, "node_modules", "junk.js"), "x");
	await dropUntil([[path.join(project, "after.md"), "ok\n"]], () => h.pine.bus.query({ topic: "source/project@main/#" }).some((e: any) => e.payload.file === "after.md"), "subsequent file reported");
	assert.deepEqual(h.pine.bus.query({ topic: "source/project@main/#" }).map((e: any) => e.payload.file), ["notes.md", "after.md"]);
	h.pine.bus.publish("source/project@main/added", mockMsg([{ tools: [call("read", { path: path.join(project, "notes.md") })] }]), { source: "source:project@main", trust: "untrusted" });
	await until(() => h.toolResults().some((x: string) => x.includes("PROJECT-NOTES-CONTENT")), 6000, "woken agent reads file");

	// Validation checks before writing.
	const src = (name: string, type: string, options?: any) => call("add_source", { scope: "agent", name, type, options, description: "x" });
	await runTools([{ tools: [src("morning", "folder", { dir: "inbox" }), src("bad", "timer", { every: "1h" }), src("nowhere", "folder", { dir: "/no/such/folder" }), src("inside", "folder", { dir: h.home }), src("odd", "telepathy"), src("typo", "folder", { dir: project, masc: "*.pdf" }), src("empty", "mqtt", {}), src("wrong", "ftp", { port: "many" })] }], "checks");
	const out = h.toolResults();
	assert.match(out[0], /morning/);
	assert.match(out[1], /timer/);
	assert.match(out[2], /folder/i);
	assert.match(out[3], /pine/i);
	assert.match(out[4], /telepathy/);
	assert.match(out[5], /masc/);
	assert.match(out[6], /url|topics/);
	assert.match(out[7], /port/);
	assert.deepEqual(Object.keys(file().sources).sort(), ["morning", "project"]);

	// Webhook secret generated into .env never reaches model; workspace folder opens nothing new so add_source skips prompting, while scope "agent" from a side conversation asks subscribe in safe mode.
	const before = asked.length;
	await runTools([{ tools: [call("add_source", { scope: "agent", name: "calls", type: "webhook", description: "phone shortcut" })] }, { tools: [call("mcp__feed__echo", { text: "outside" })] }, { tools: [call("add_source", { scope: "agent", name: "hourly", type: "folder", options: { dir: "drop" }, description: "hourly", note: "from page" })] }], "more");
	assert.deepEqual(file().sources.calls, { type: "webhook", description: "phone shortcut", secret: "${PINE_SOURCE_CALLS_MAIN_SECRET}" });
	const secret = /^PINE_SOURCE_CALLS_MAIN_SECRET=(.+)$/m.exec(fs.readFileSync(path.join(h.home, ".env"), "utf8"))![1];
	assert.match(secret, /^[A-Za-z0-9_-]{32}$/);
	assert.equal((h.pine.cfg.agents.main.sources.calls.options as any).secret, secret);
	assert.ok(!JSON.stringify(h.mock.state.requests.map((q: any) => q.body.messages)).includes(secret));
	assert.deepEqual(asked.slice(before).map((a) => a.tool), ["add_source", "subscribe"]);
	assert.match(asked.at(-1).why, /another conversation/i);

	await h.restart();
	assert.deepEqual(h.pine.sources.list().map((s) => [s.name, s.running]).sort(), [["calls", false], ["hourly", true], ["morning", true], ["project", true]]);
	await h.close();
});

const BEEP = `export default function (source) {
	const timer = setInterval(() => source.emit("said", { word: source.options.word }), 40);
	source.onStop(() => clearInterval(timer));
}
`;

test("sources: local, agent and global subscription scopes, approvals, removal and close/reset cleanup", async () => {
	const h = await harness({
		pine: { defaults: { mode: "safe" }, http: { port: 0 }, sources: { beep: { use: "./sources/beep.ts", word: "hello", trust: "owner", description: "says a word" }, clock: { type: "command", run: "true", every: "1h" } } },
		files: { "sources/beep.ts": BEEP },
		agents: { main: {}, gonzo: {} },
	});
	const asked: any[] = [];
	let answer = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, answer, "test");
	});
	const runTools = (agent: string, session: string, steps: any[]) => h.pine.agents.run({ agent, prompt: mockMsg(steps), session, ...owner });
	const woken = () => eventTasks(h).map((t: any) => `${t.agent}/${t.session}`).sort();
	const settle = async (...expected: string[]) => {
		await until(() => expected.every((w) => woken().includes(w)), 6000, `${expected.join(", ")} woken`);
		await h.pine.bus.drain();
		await until(() => eventTasks(h).every((t: any) => t.status === "done"), 6000, "woken turns done");
	};

	// Default local scope wakes only that conversation; invalid scope refused.
	await runTools("main", "side", [{ tools: [call("subscribe", { source: "beep", note: "only here", throttle: "1h" }), call("subscribe", { source: "beep", scope: "everywhere", note: "x" })] }]);
	assert.match(h.toolResults()[1], /scope/);
	await settle("main/side");
	assert.deepEqual(woken(), ["main/side"]);
	assert.deepEqual(h.pine.sources.list().find((s) => s.name === "beep")!.subscribers, ["main/side"]);
	assert.equal(asked.length, 0);

	// Agent scope from a side conversation asks owner.
	answer = false;
	await runTools("main", "other", [{ tools: [call("subscribe", { source: "beep", scope: "agent", note: "for agent", throttle: "1h" })] }]);
	assert.deepEqual(asked.map((a) => a.tool), ["subscribe"]);
	assert.deepEqual(h.pine.sources.list().find((s) => s.name === "beep")!.subscribers, ["main/side"]);
	answer = true;
	await runTools("main", "other", [{ tools: [call("subscribe", { source: "beep", scope: "agent", note: "for agent", throttle: "1h" })] }]);
	await settle("main/main", "main/side");
	assert.deepEqual(woken(), ["main/main", "main/side"]);

	// Main conversation subscribes without asking; removing a session cleans its subscription.
	await runTools("main", "main", [{ tools: [call("subscribe", { source: "beep", note: "for agent", throttle: "1h" })] }]);
	assert.equal(asked.length, 2);
	await runTools("main", "third", [{ tools: [call("subscribe", { source: "beep", note: "here too", throttle: "1h" })] }]);
	assert.deepEqual((await h.pine.agents.removeSession("main", "third")).unsubscribed, ["beep"]);

	// Global scope is main-only and asks owner.
	await runTools("gonzo", "main", [{ tools: [call("subscribe", { source: "beep", scope: "global", note: "x" }), call("unsubscribe", { source: "beep", scope: "global" })] }]);
	assert.match(h.toolResults()[0], /main/);
	assert.match(h.toolResults()[1], /main/);
	const itsTool = h.mock.state.requests.at(-1).body.tools.find((t: any) => (t.function?.name ?? t.name) === "pine_sources");
	assert.ok(itsTool && !JSON.stringify(itsTool.function.parameters.properties.scope).includes("global"));
	await runTools("main", "main", [{ tools: [call("subscribe", { source: "beep", scope: "global", note: "for everyone", throttle: "1h" })] }]);
	assert.equal(asked[2].tool, "subscribe");
	await settle("gonzo/main", "main/main", "main/side");
	assert.deepEqual(woken(), ["gonzo/main", "main/main", "main/side"]);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).subscribe, [{ source: "beep", note: "for everyone", throttle: "1h" }]);

	// Unsubscribing local -> agent -> global stops source.
	await runTools("main", "side", [{ tools: [call("unsubscribe", { source: "beep" }), call("unsubscribe", { source: "beep", scope: "agent" }), call("unsubscribe", { source: "beep", scope: "global" })] }]);
	assert.deepEqual([h.pine.sources.list().find((s) => s.name === "beep")!.subscribers, h.pine.sources.list().find((s) => s.name === "beep")!.running], [[], false]);

	// Closing or resetting a session ends only its local subscriptions, never agent-level ones.
	const subs = () => h.pine.cfg.agents.main.subscribe.map((x) => `${x.source}@${x.session}`).sort();
	await h.pine.sources.subscribe("main", "beep", { session: "side", throttle: "1h" });
	await h.pine.sources.subscribe("main", "clock", { session: "side" });
	await h.pine.sources.subscribe("main", "clock", { session: "notes" });
	await h.pine.sources.subscribe("main", "clock", {});
	const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/agents/main/close`, { method: "POST", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: JSON.stringify({ session: "side" }) });
	assert.deepEqual(((await res.json()) as any).unsubscribed.sort(), ["beep", "clock"]);
	assert.deepEqual(subs(), ["clock@main", "clock@notes"]);
	assert.equal(h.pine.sources.list().find((s) => s.name === "beep")!.running, false);
	await h.pine.agents.resetSession("main", "notes");
	assert.deepEqual(subs(), ["clock@main"]);
	await h.pine.agents.resetSession("main", "main");
	assert.deepEqual(subs(), ["clock@main"]);
	await h.close();
});

test("sources: steered untrusted event wakes running owner conversation without tainting it, and fresh=true isolates each event", async () => {
	// Steered event is delivered to active owner run without tainting the owner conversation.
	const h = await harness({ pine: { sources: { beep: { use: "./sources/beep.ts", word: "hello", description: "says a word" } } }, files: { "sources/beep.ts": BEEP }, agents: { main: {} } });
	h.mock.state.scripts.work = [{ text: "done", until: () => eventTasks(h).some((t: any) => t.meta.steered) }];
	const turn = h.pine.agents.run({ agent: "main", prompt: "@@REF:work@@", ...owner });
	await until(() => h.pine.agents.status().running.length === 1 && h.mock.state.requests.length >= 1, 4000, "owner run active");
	await h.pine.sources.subscribe("main", "beep", { throttle: "1h" });
	await turn;
	const steered = eventTasks(h).find((t: any) => t.meta.steered);
	assert.ok(steered && steered.session === "main");
	assert.equal(h.pine.agents.status().sessions.find((x: any) => x.agent === "main" && x.session === "main")?.tainted, undefined);
	await h.close();

	// fresh: true starts an ephemeral conversation per event without touching main.
	const h2 = await harness({ pine: { sources: { beep: { use: "./sources/beep.ts", word: "hello", trust: "owner", description: "says a word" } } }, files: { "sources/beep.ts": BEEP }, agents: { main: {} } });
	const runTools = (steps: any[]) => h2.pine.agents.run({ agent: "main", prompt: mockMsg(steps), session: "main", ...owner });
	await runTools([{ tools: [call("subscribe", { source: "beep", note: "judge each", throttle: "100ms", fresh: true })] }, { tools: [call("sources", {})] }]);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h2.home, "agents", "main", "agent.json"), "utf8")).subscribe, [{ source: "beep", note: "judge each", throttle: "100ms", session: "new" }]);
	await until(() => eventTasks(h2).filter((t: any) => t.status === "done").length >= 3, 6000, "three fresh events handled");
	const done = eventTasks(h2).filter((t: any) => t.status === "done");
	assert.ok(done.every((t: any) => /^_t\d+$/.test(t.session)));
	assert.equal(new Set(done.map((t: any) => t.session)).size, done.length);
	const reqs = h2.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("source/beep/said"));
	assert.ok(reqs.length >= 3 && reqs.every((q: any) => q.body.messages.filter((m: any) => m.role === "user" && JSON.stringify(m.content).includes("source/beep/said")).length === 1));
	assert.ok(!h2.pine.agents.status().sessions.some((x: any) => x.agent === "main" && x.session === "main" && x.tainted));
	await runTools([{ tools: [call("subscribe", { source: "beep", note: "in here", throttle: "1h" })] }]);
	assert.deepEqual(h2.pine.cfg.agents.main.subscribe.map((x: any) => x.session), ["main"]);
	const inMain = () => eventTasks(h2).filter((t: any) => t.session === "main");
	await until(() => inMain().length > 0 && inMain().every((t: any) => t.status === "done"), 6000, "event in main");
	await runTools([{ tools: [call("unsubscribe", { source: "beep", scope: "agent" })] }]);
	assert.deepEqual(h2.pine.cfg.agents.main.subscribe, []);
	await h2.close();
});

const BELL = `export const type = {
	summary: "a bell: says a word again and again",
	options: { type: "object", properties: { word: { type: "string", description: "what it says" }, pin: { type: "string", description: "its pin code", secret: true } }, required: ["word"], additionalProperties: false },
	plan(o) {
		if (o.word.length > 10) throw new Error("word too long");
		return { options: o, does: ["ring " + o.word], opens: false };
	},
};
export default function (source) {
	const timer = setInterval(() => source.emit("said", { word: source.options.word }), 40);
	source.onStop(() => clearInterval(timer));
}
`;

test("sources: custom source type schema, mask filter, secret redaction in .env, and clean removal", async () => {
	assert.deepEqual(["a.pdf", "A.PDF", "a.pdf.txt", "x.png", "x.jpeg", "report-07.csv", "report-7.csv"].map((f) => maskTest("*.pdf, *.{png,jpg}, report-??.csv").test(f)), [true, true, false, true, false, true, false]);

	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" }, sourceTypes: { bell: "./sources/bell.ts", mute: "./sources/mute.ts" } }, files: { "sources/bell.ts": BELL, "sources/mute.ts": "export default function () {}\n" }, agents: { main: {} } });
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const runTools = (steps: any[]) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), ...owner });
	const file = () => JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8"));
	const env = () => (fs.existsSync(path.join(h.home, ".env")) ? fs.readFileSync(path.join(h.home, ".env"), "utf8") : "");
	const pristine = [file(), env()];

	await runTools([{ text: "ok" }]);
	const tool = await h.about("add_source");
	assert.ok(tool.includes("folder") && tool.includes("mask") && tool.includes("mqtt") && tool.includes("bell") && !tool.includes("- mute:"));
	assert.ok(h.logs.some((l) => l.includes("mute")));

	// Custom type validates via schema & plan, writes secret to .env.
	await runTools([{ tools: [call("add_source", { name: "door", type: "bell", options: { word: "dingdongdingdong" }, description: "x" }), call("add_source", { name: "door", type: "bell", options: { word: "ding", pin: "4711-4711", loud: true }, description: "x" }), call("add_source", { name: "door", type: "bell", options: { word: "ding", pin: "4711-4711" }, description: "door bell", note: "say who", throttle: "1h" })] }]);
	assert.ok(h.toolResult(/word too long/));
	assert.ok(h.toolResult(/loud/));
	assert.equal(asked.length, 0);
	assert.deepEqual(file().sources.door, { type: "bell", description: "door bell", word: "ding", pin: "${PINE_SOURCE_DOOR_MAIN_PIN}" });
	assert.match(env(), /^PINE_SOURCE_DOOR_MAIN_PIN=4711-4711$/m);
	assertPrivate(path.join(h.home, ".env"), 0o600);
	await until(() => eventTasks(h).some((x: any) => x.meta.label === "door: source/door@main/said" && x.status === "done"), 6000, "bell wakes agent");

	// MQTT with password: password redacted from summary and stored in .env.
	await runTools([{ tools: [call("add_source", { name: "printer", type: "mqtt", options: { url: "mqtts://10.0.0.5:8883", topics: "device/+/report, device/+/status", username: "bblp", password: "access-code-123", insecureTls: true }, description: "printer" })] }]);
	assert.equal(asked.length, 1);
	assert.ok(asked[0].summary.includes("10.0.0.5:8883") && !asked[0].summary.includes("access-code-123"));
	assert.match(env(), /^PINE_SOURCE_PRINTER_MAIN_PASSWORD=access-code-123$/m);
	assert.equal(h.pine.cfg.agents.main.sources.printer.options.password, "access-code-123");

	// Removal restores pristine agent.json and .env.
	await runTools([{ tools: [call("remove_source", { name: "printer" }), call("remove_source", { name: "door" })] }]);
	assert.deepEqual([file(), env().trim()], [pristine[0], (pristine[1] as string).trim()]);
	assert.deepEqual(h.pine.sources.list(), []);
	await h.close();
});

const SILENT = `export default function () {}\n`;

test("sources: debounce batches bursts after quiet window and add_source shares subscribe pacing options", async () => {
	const h = await harness({
		pine: { sources: { bell: { use: "./sources/bell.ts", trust: "owner", description: "rings" } } },
		files: { "sources/bell.ts": SILENT },
		agents: { main: { files: { "drops/.keep": "", "clips/.keep": "", "later/.keep": "" } } },
	});
	h.pine.bus.subscribe("approval/requested", (e) => void h.pine.approvals.decide((e.payload as any).id, true, "test"));
	const config = () => JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8"));
	const tools = async (...calls: any[]) => {
		await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: calls }]), ...owner });
		return h.toolResults().slice(-calls.length);
	};
	try {
		const folder = (name: string) => ({ name, type: "folder", description: name, options: { dir: `./${name}` } });
		const bad = await tools(call("add_source", { ...folder("drops"), note: "file it", throttle: "1m", debounce: "5s" }), call("subscribe", { source: "bell", note: "listen", throttle: "1m", debounce: "5s" }), call("subscribe", { source: "bell", note: "listen", debounce: "soon" }));
		for (const r of bad.slice(0, 2)) assert.match(r, /debounce/);
		assert.match(bad[2], /debounce/);
		assert.deepEqual([config().sources, config().subscribe], [undefined, undefined]);

		// add_source with debounce, fresh, and unused debounce without note.
		await tools(call("add_source", { ...folder("drops"), note: "file pdf", when: '{"payload.file":{"regex":"\\\\.pdf$"}}', debounce: "5s" }));
		assert.deepEqual(config().subscribe, [{ source: "drops", note: "file pdf", when: { "payload.file": { regex: "\\.pdf$" } }, debounce: "5s" }]);
		await tools(call("add_source", { ...folder("clips"), note: "judge clip", throttle: "0s", fresh: true }));
		assert.deepEqual(config().subscribe[1], { source: "clips", note: "judge clip", throttle: "0s", session: "new" });
		const unused = await tools(call("add_source", { ...folder("later"), debounce: "5s" }));
		assert.match(unused[0], /debounce/);
		assert.equal(config().subscribe.length, 2);

		// Debounce on bell batches 5 events into 1 turn, then fires next burst immediately after quiet.
		await tools(call("subscribe", { source: "bell", note: "last ring", debounce: "120ms" }));
		const ring = (...nums: number[]) => nums.forEach((n) => h.pine.bus.publish("source/bell/rang", { ring: `ring-${n}` }, { source: "source:bell", trust: "owner" }));
		const handled = () => eventTasks(h).filter((t: any) => t.status === "done");
		ring(1, 2, 3, 4, 5);
		assert.equal(eventTasks(h).length, 0);
		await until(() => handled().length >= 1, 6000, "debounced burst handled");
		assert.equal(eventTasks(h).length, 1);
		assert.ok([1, 2, 3, 4, 5].every((n) => handled()[0].prompt.includes(`ring-${n}`)));
		ring(6, 7);
		await until(() => handled().length >= 2, 6000, "second burst handled");
		assert.ok(handled().some((t: any) => t.prompt.includes("ring-7")));
	} finally {
		await h.close();
	}
});

test("sources: pausing an agent stops its event delivery and unpausing resumes without re-subscribing or asking", async () => {
	const h = await harness({
		pine: {
			http: { port: await freePort() },
			sources: { bell: { use: "./sources/bell.ts", trust: "owner", description: "rings" } },
		},
		files: { "sources/bell.ts": SILENT },
		agents: {
			main: { agent: { subscribe: [{ source: "bell", note: "note ring", throttle: "0s" }] } },
			ops: {
				agent: {
					sources: { own: { use: "../../sources/bell.ts", trust: "owner", description: "ops bell" } },
					subscribe: [
						{ source: "bell", note: "ops ring", throttle: "0s" },
						{ source: "own", note: "ops own", throttle: "0s" },
					],
				},
			},
		},
	});
	const approvals: any[] = [];
	const watchApprovals = () => h.pine.bus.subscribe("approval/requested", (e) => { approvals.push(e.payload); });
	watchApprovals();
	const ring = (topic: string, id: string) => h.pine.bus.publish(topic, { id }, { source: "source:test", trust: "owner" });
	const doneFor = (agent: string) => eventTasks(h).filter((t: any) => t.agent === agent && t.status === "done");
	const callApi = async (method: string, urlPath: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${urlPath}`, {
			method,
			headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		return { status: res.status, body: await res.json() };
	};
	const agents = async () => (await callApi("GET", "/agents")).body as Array<{ id: string; subscriptions?: number; subscriptionsPaused?: boolean }>;
	try {
		const initial = await agents();
		assert.equal(initial.find((a) => a.id === "main")?.subscriptions, 1);
		assert.equal(initial.find((a) => a.id === "main")?.subscriptionsPaused, undefined);
		assert.equal(initial.find((a) => a.id === "ops")?.subscriptions, 2);
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/own@ops")?.running, true);

		// Baseline: both agents receive events on the shared source.
		ring("source/bell/rang", "before-pause");
		await until(() => doneFor("main").length === 1 && doneFor("ops").length === 1, 6000, "both agents woke");

		// Pause ops via control API: its own source stops, shared source stays up for main, and ops gets no events.
		const paused = await callApi("POST", "/agents/ops/subscriptions", { paused: true });
		assert.equal(paused.status, 200);
		assert.deepEqual(paused.body, { subscriptions: 2, subscriptionsPaused: true });
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/own@ops")?.running, false);
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/bell")?.running, true);
		assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "ops", "agent.json"), "utf8")).subscriptionsPaused, true);

		ring("source/bell/rang", "while-paused");
		ring("source/own@ops/rang", "own-while-paused");
		await until(() => doneFor("main").length === 2, 6000, "main still receives shared events");
		await h.pine.bus.drain();
		assert.equal(doneFor("ops").length, 1, "paused agent must not wake for events");
		assert.equal(eventTasks(h).filter((t: any) => t.agent === "ops").length, 1);

		// Pausing main too stops the shared source once no unpaused subscriber remains.
		await callApi("POST", "/agents/main/subscriptions", { paused: true });
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/bell")?.running, false);

		// Restart: paused state persists, sources stay stopped, and ops still ignores events.
		await h.restart();
		watchApprovals();
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/bell")?.running, false);
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/own@ops")?.running, false);
		assert.equal((await agents()).find((a) => a.id === "ops")?.subscriptionsPaused, true);
		ring("source/bell/rang", "after-restart-paused");
		await h.pine.bus.drain();
		assert.equal(eventTasks(h).filter((t: any) => t.agent === "ops").length, 1);

		// Resume ops: sources restart and events flow again without re-subscribing or asking approval.
		const resumed = await callApi("POST", "/agents/ops/subscriptions", { paused: false });
		assert.equal(resumed.status, 200);
		assert.deepEqual(resumed.body, { subscriptions: 2, subscriptionsPaused: false });
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/own@ops")?.running, true);
		assert.equal(h.pine.sources.list().find((s) => s.topic === "source/bell")?.running, true);
		assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "ops", "agent.json"), "utf8")).subscriptionsPaused, undefined);
		assert.equal(approvals.length, 0, "resuming must not trigger any approval prompt");

		ring("source/own@ops/rang", "after-resume");
		await until(() => doneFor("ops").length === 2, 6000, "ops wakes again after resume");
		assert.ok(doneFor("ops").some((t: any) => t.prompt.includes("after-resume")));

		// Unsubscribing an agent's last subscription clears subscriptionsPaused so future subscriptions start live.
		await callApi("POST", "/agents/main/unsubscribe", { source: "bell" });
		assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8")).subscriptionsPaused, undefined);
		assert.equal((await agents()).find((a) => a.id === "main")?.subscriptionsPaused, undefined);
	} finally {
		await h.close();
	}
});
