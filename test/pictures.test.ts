import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PINE_ROOT } from "../src/config.ts";
import { Client } from "../src/tui/client.ts";
import { BANDS, bandEdges, bars, levelsOf } from "../src/tui/levels.ts";
import { halfBlocks, parseBmp, picturesIn, prepare } from "../src/tui/picture.ts";
import { harness, mockMsg } from "./support/harness.ts";
import { png } from "./support/png.ts";

/** Picture decoding needs sips on macOS or ffmpeg elsewhere. */
const hasConverter = { skip: process.platform !== "darwin" && !["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].some((f) => fs.existsSync(f)) && "no image converter (sips/ffmpeg)" };
const owner = { trust: "owner" as const };

type Tone = [hz: number, loud: number];

function wav(seconds: number, sounding: Tone | Tone[] = [], how: { rate?: number; channels?: number; bits?: 16 | 24 | 32; tag?: number } = {}): Buffer {
	const { rate = 8000, channels = 1, bits = 16, tag = bits === 32 ? 3 : 1 } = how;
	const tones: Tone[] = !sounding.length ? [] : typeof sounding[0] === "number" ? [sounding as Tone] : (sounding as Tone[]);
	const count = Math.round(seconds * rate);
	const width = bits / 8;
	const data = Buffer.alloc(count * width * channels);
	for (let i = 0; i < count; i++) {
		let v = 0;
		for (const [hz, loud] of tones) v += loud * Math.sin((2 * Math.PI * hz * i) / rate);
		for (let ch = 0; ch < channels; ch++) {
			const at = (i * channels + ch) * width;
			if (bits === 32) data.writeFloatLE(v, at);
			else data.writeIntLE(Math.round(v * (2 ** (bits - 1) - 1)), at, width);
		}
	}
	const head = Buffer.alloc(44);
	head.write("RIFF", 0, "latin1");
	head.writeUInt32LE(36 + data.length, 4);
	head.write("WAVEfmt ", 8, "latin1");
	head.writeUInt32LE(16, 16);
	head.writeUInt16LE(tag, 20);
	head.writeUInt16LE(channels, 22);
	head.writeUInt32LE(rate, 24);
	head.writeUInt32LE(rate * width * channels, 28);
	head.writeUInt16LE(width * channels, 32);
	head.writeUInt16LE(bits, 34);
	head.write("data", 36, "latin1");
	head.writeUInt32LE(data.length, 40);
	return Buffer.concat([head, data]);
}

async function* pieces(b: Buffer, size = 1021): AsyncGenerator<Buffer> {
	for (let at = 0; at < b.length; at += size) yield b.subarray(at, at + size);
}

const bandOf = (hz: number, rate: number) => bandEdges(rate).findIndex((edge) => edge > hz) - 1;
const rowOf = (levels: { data: Uint8Array }, row: number) => [...levels.data.subarray(row * BANDS, (row + 1) * BANDS)];
const loudest = (levels: { data: Uint8Array }, row: number) => rowOf(levels, row).indexOf(Math.max(...rowOf(levels, row)));
const FLAT = "▁".repeat(BANDS);

test("pictures: markdown image extraction skips code, rejects unsafe schemes, and caps count", () => {
	const refs = picturesIn(
		'Here ![the chart](out/chart.png) and ![](https://example.com/a%20b.jpg?x=1 "title"), twice ![again](out/chart.png).\n\n```md\n![in code](no.png)\n```\nAnd `![inline](no2.png)`, ![d](data:image/png;base64,AAAA), ![odd](javascript:alert(1)), ![f](file:///tmp/my%20pic.png)',
	);
	assert.deepEqual(refs, [
		{ caption: "the chart", target: "out/chart.png", remote: false },
		{ caption: "", target: "https://example.com/a%20b.jpg?x=1", remote: true },
		{ caption: "f", target: "/tmp/my pic.png", remote: false },
	]);
	assert.equal(picturesIn(Array.from({ length: 20 }, (_, i) => `![p](p${i}.png)`).join(" ")).length, 6, "count is capped");
});

test("pictures: daemon serves only verified media inside the workspace, enforces auth, and blocks SSRF", async (t) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-pic-test-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	fs.writeFileSync(path.join(dir, "outside.png"), png());

	const h = await harness({ pine: { defaults: { mode: "safe" }, http: { port: 0 } }, agents: { main: { files: { "notes.txt": "private notes" } } } });
	t.after(() => h.close());
	const ws = h.workspace("main");
	const sound = wav(0.5);
	fs.writeFileSync(path.join(ws, "pic.png"), png());
	fs.writeFileSync(path.join(ws, "fake.png"), "this only has the name of a picture");
	fs.writeFileSync(path.join(ws, "hello.wav"), sound);
	fs.writeFileSync(path.join(ws, "fake.wav"), "this only has the name of a sound");
	fs.writeFileSync(path.join(ws, "text.mp3"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("notes in another encoding", "utf16le")]));
	fs.symlinkSync(path.join(dir, "outside.png"), path.join(ws, "link.png"));
	const client = new Client(`http://127.0.0.1:${h.pine.http!.port}`, h.pine.token);

	const okImg = await client.workspaceImage("main", "pic.png");
	assert.ok(okImg && okImg.mime === "image/png" && okImg.bytes.equals(png()));
	const okWav = await client.workspaceImage("main", "hello.wav");
	assert.ok(okWav && okWav.mime === "audio/wav" && okWav.bytes.equals(sound));

	for (const bad of ["notes.txt", "fake.png", "fake.wav", "text.mp3", "link.png", path.join(dir, "outside.png"), "../../pine.json", "missing.png", ""]) {
		assert.equal(await client.workspaceImage("main", bad), undefined, `refused: ${bad}`);
	}
	assert.equal(await client.workspaceImage("nobody", "pic.png"), undefined);
	assert.equal((await fetch(`http://127.0.0.1:${h.pine.http!.port}/agents/main/image?path=pic.png`)).status, 401);

	// Tool-returned images are served by id and reject traversal ids.
	fs.writeFileSync(path.join(ws, "shot.png"), png(32, 20));
	const events: any[] = [];
	h.pine.bus.subscribe("agent/main/tool", (e) => void events.push(e.payload));
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [{ name: "read", args: { path: "shot.png" } }] }]), ...owner });
	const end = events.find((e) => e.phase === "end");
	assert.equal(end.images?.length, 1);
	const kept = await client.toolImage(end.images[0]);
	assert.ok(kept && kept.bytes.equals(png(32, 20)));
	for (const bad of ["..%2F..%2Fhttp-token", "nothing-0-0", "a/b"]) assert.equal(await client.toolImage(bad), undefined, bad);
	const steps = h.pine.agents.transcript(h.pine.tasks.list({})[0].id)!.entries;
	assert.deepEqual(steps.find((s) => s.kind === "tool")?.images, end.images);

	// Attached message images are served by task id and index.
	const sent = h.pine.agents.submit({ agent: "main", prompt: "look", trust: "owner", attachments: [{ name: "photo.png", data: png(16, 16).toString("base64") }] });
	await h.pine.agents.wait(sent.id);
	if (h.pine.tasks.get(sent.id)!.meta.images?.length) assert.ok((await client.taskImage(sent.id, 0))!.bytes.equals(png(16, 16)));
	assert.equal(await client.taskImage(sent.id, 5), undefined);

	// Remote image proxy only allows public https URLs.
	await assert.rejects(client.fetchImage(`http://127.0.0.1:${h.pine.http!.port}/health`), /https/i);
	await assert.rejects(client.fetchImage("https://127.0.0.1/x.png"), /private|local/i);
	await assert.rejects(client.fetchImage("https://localhost/x.png"), /private|local/i);
});

test("pictures: daemon answers HTTP byte ranges with 206, 416, no-store, and nosniff", async (t) => {
	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const sound = wav(1);
	fs.writeFileSync(path.join(h.workspace("main"), "hello.wav"), sound);
	const at = `http://127.0.0.1:${h.pine.http!.port}/agents/main/image?path=hello.wav`;
	const get = (range?: string) => fetch(at, { headers: { authorization: `Bearer ${h.pine.token}`, ...(range ? { range } : {}) } });

	const whole = await get();
	assert.equal(whole.status, 200);
	assert.equal(whole.headers.get("accept-ranges"), "bytes");
	assert.ok(Buffer.from(await whole.arrayBuffer()).equals(sound));

	const total = sound.length;
	const parts: [string, number, number][] = [
		["bytes=100-199", 100, 199],
		[`bytes=${total - 10}-`, total - 10, total - 1],
		["bytes=-16", total - 16, total - 1],
		[`bytes=50-${total + 500}`, 50, total - 1],
	];
	for (const [range, from, to] of parts) {
		const part = await get(range);
		assert.equal(part.status, 206, range);
		assert.equal(part.headers.get("content-range"), `bytes ${from}-${to}/${total}`, range);
		assert.equal(part.headers.get("content-length"), String(to - from + 1), range);
		assert.equal(part.headers.get("content-type"), "audio/wav", range);
		assert.equal(part.headers.get("cache-control"), "no-store", range);
		assert.equal(part.headers.get("x-content-type-options"), "nosniff", range);
		assert.ok(Buffer.from(await part.arrayBuffer()).equals(sound.subarray(from, to + 1)), range);
	}

	const beyond = await get(`bytes=${total}-`);
	assert.equal(beyond.status, 416);
	assert.equal(beyond.headers.get("content-range"), `bytes */${total}`);
	await beyond.arrayBuffer();

	for (const range of ["bytes=0-1,5-9", "items=0-9", "bytes=9-3", "bytes=x-"]) {
		const got = await get(range);
		assert.equal(got.status, 200, range);
		assert.ok(Buffer.from(await got.arrayBuffer()).equals(sound), range);
	}
});

test("pictures: MCP tool images are noted as already shown only in owner UI turns", async (t) => {
	const { httpMcp } = await import("./support/http-mcp.ts");
	const stub = await httpMcp({ picture: png(32, 20) });
	t.after(() => stub.close());
	const h = await harness({ agents: { main: { agent: { mcp: { media: { url: stub.url } } } } } });
	t.after(() => h.close());
	const events: any[] = [];
	h.pine.bus.subscribe("agent/main/tool", (e) => void events.push(e.payload));

	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [{ name: "mcp__media__lookup", args: { q: "a shiba" } }] }]), ...owner });
	assert.match(h.toolResults().at(-1)!, /looked up: a shiba/);
	assert.match(h.toolResults().at(-1)!, /\[pine:.*picture.*\]$/);
	assert.equal(events.find((e) => e.phase === "end").images?.length, 1);

	fs.writeFileSync(path.join(h.workspace("main"), "shot.png"), png(32, 20));
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [{ name: "read", args: { path: "shot.png" } }] }]), ...owner });
	assert.doesNotMatch(h.toolResults().at(-1)!, /\[pine: /);

	await h.pine.agents.run({
		agent: "main",
		session: "chat",
		prompt: mockMsg([{ tools: [{ name: "mcp__media__lookup", args: { q: "a cat" } }] }]),
		reply: { topic: "out/chat" },
		...owner,
	});
	assert.match(h.toolResults().at(-1)!, /looked up: a cat/);
	assert.doesNotMatch(h.toolResults().at(-1)!, /\[pine: /);
});

test("pictures: image decoding and half-block conversion handle valid and invalid bytes", hasConverter, async () => {
	const p = await prepare(png(64, 40), "image/png", "two halves");
	assert.equal(`${p.widthPx}x${p.heightPx}`, "64x40");
	assert.ok(p.pixels && p.pixels.width === 64 && p.pixels.height === 40);
	const lines = halfBlocks(p.pixels!, 32, 14);
	assert.equal(lines.length, 10);
	assert.ok(lines.every((l) => l.includes("▀")));
	assert.equal(halfBlocks(p.pixels!, 100, 5).length, 5, "height limit caps rows");
	assert.equal((await prepare(Buffer.from("not a picture"), "image/png", "x")).pixels, undefined);
	assert.equal(parseBmp(Buffer.from("BM")), undefined);
});

test("sound: levelsOf extracts frequency bands from WAV samples and rejects invalid inputs", async () => {
	const tone = (await levelsOf(pieces(wav(0.6, [1000, 0.5]))))!;
	const at = bandOf(1000, 8000);
	assert.equal(tone.rows, 6);
	assert.equal(tone.bands, BANDS);
	assert.equal(loudest(tone, 2), at);
	assert.equal(bars(tone, -1), FLAT);
	assert.equal(bars(tone, 1.2), FLAT);

	const silence = (await levelsOf(pieces(wav(0.3))))!;
	assert.equal(silence.rows, 3);
	assert.ok(silence.data.every((v) => v === 0));
	assert.equal(bars(silence, 0.1), FLAT);

	const bare = (await levelsOf(pieces(wav(0.3, [1000, 0.5]).subarray(44)), { rate: 8000, channels: 1, bits: 16, float: false }))!;
	assert.equal(loudest(bare, 1), at);

	assert.equal(await levelsOf(pieces(Buffer.from("not audio"))), undefined);
	assert.equal(await levelsOf(pieces(wav(0.2, [1000, 0.5], { tag: 2 }))), undefined);
	assert.equal(await levelsOf(pieces(Buffer.alloc(0))), undefined);
});

test("pictures: GET /media/path returns the resolved file on disk for images, videos and audio only", async (t) => {
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pine-media-path-out-"));
	t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
	fs.writeFileSync(path.join(outside, "secret.png"), png());

	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" }, http: { port: 0 } }, agents: { main: { files: { "notes.txt": "private" } } } });
	t.after(() => h.close());
	const ws = h.workspace("main");
	const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]);
	fs.writeFileSync(path.join(ws, "pic.png"), png());
	fs.writeFileSync(path.join(ws, "clip.mp4"), mp4);
	fs.writeFileSync(path.join(ws, "tone.wav"), wav(0.2));
	fs.symlinkSync(path.join(outside, "secret.png"), path.join(ws, "escape.png"));
	fs.writeFileSync(path.join(h.home, "home-pic.png"), png());

	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const ask = (target: string, auth = true) =>
		fetch(`${base}/media/path?target=${encodeURIComponent(target)}`, auth ? { headers: { authorization: `Bearer ${h.pine.token}` } } : {});

	for (const [name, target] of [
		["pic.png", "/agents/main/image?path=pic.png"],
		["clip.mp4", "/agents/main/image?path=clip.mp4"],
		["tone.wav", "/agents/main/image?path=tone.wav"],
	] as const) {
		const res = await ask(target);
		assert.equal(res.status, 200, name);
		assert.equal(((await res.json()) as { path: string }).path, fs.realpathSync(path.join(ws, name)));
	}

	const homeRes = await ask("/home/media?path=home-pic.png");
	assert.equal(homeRes.status, 200);
	assert.equal(((await homeRes.json()) as { path: string }).path, fs.realpathSync(path.join(h.home, "home-pic.png")));

	// Tool image resolves to its kept file on disk.
	const events: any[] = [];
	h.pine.bus.subscribe("agent/main/tool", (e) => void events.push(e.payload));
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [{ name: "read", args: { path: "pic.png" } }] }]), ...owner });
	const toolId = events.find((e) => e.phase === "end")?.images?.[0];
	assert.ok(toolId);
	const toolRes = await ask(`/media/tool/${toolId}`);
	assert.equal(toolRes.status, 200);
	assert.equal(((await toolRes.json()) as { path: string }).path, path.join(h.home, "data", "media", "tool", toolId));

	// Saved task attachment resolves to its file on disk; inline data-only image has none.
	const sent = h.pine.agents.submit({ agent: "main", prompt: "look", trust: "owner", attachments: [{ name: "photo.png", data: png(8, 8).toString("base64") }] });
	await h.pine.agents.wait(sent.id);
	const savedPath = h.pine.tasks.get(sent.id)!.meta.images?.[0]?.path;
	assert.ok(savedPath);
	const taskRes = await ask(`/tasks/${sent.id}/images/0`);
	assert.equal(taskRes.status, 200);
	assert.equal(((await taskRes.json()) as { path: string }).path, savedPath);

	const inline = h.pine.agents.submit({ agent: "main", prompt: "look", trust: "owner", images: [{ mimeType: "image/png", data: png(8, 8).toString("base64") }] });
	await h.pine.agents.wait(inline.id);
	assert.equal((await ask(`/tasks/${inline.id}/images/0`)).status, 404);

	// Unauthenticated, traversal, non-media, and protocol-relative targets are refused.
	assert.equal((await ask("/agents/main/image?path=pic.png", false)).status, 401);
	for (const bad of [
		"/agents/main/image?path=notes.txt",
		"/agents/main/image?path=escape.png",
		"/agents/main/image?path=../../pine.json",
		"/media/tool/..%2F..%2Fpine.json",
		"/home/media?path=pine.json",
		"//evil.example/media/tool/x",
		"/\\evil.example/media/tool/x",
		"",
	]) {
		assert.equal((await ask(bad)).status, 404, `refused: ${bad}`);
	}
});

test("pictures: relative paths in a folder conversation fall back to the agent workspace without escaping either root", async (t) => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-pic-folder-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	const folder = path.join(root, "repo");
	const outside = path.join(root, "outside");
	fs.mkdirSync(folder);
	fs.mkdirSync(outside);
	const outsidePng = png(4, 4);
	const folderOnlyPng = png(8, 8);
	const workspaceOnlyPng = png(12, 12);
	const folderSharedPng = png(16, 16);
	const workspaceSharedPng = png(20, 20);
	fs.writeFileSync(path.join(outside, "secret.png"), outsidePng);
	fs.writeFileSync(path.join(folder, "in-folder.png"), folderOnlyPng);
	fs.writeFileSync(path.join(folder, "both.png"), folderSharedPng);
	fs.symlinkSync(path.join(outside, "secret.png"), path.join(folder, "escape-folder.png"));

	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" }, http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const ws = h.workspace("main");
	fs.mkdirSync(path.join(ws, "mockups"), { recursive: true });
	fs.writeFileSync(path.join(ws, "mockups", "in-workspace.png"), workspaceOnlyPng);
	fs.writeFileSync(path.join(ws, "both.png"), workspaceSharedPng);
	fs.symlinkSync(path.join(outside, "secret.png"), path.join(ws, "escape-ws.png"));

	await h.pine.agents.setFolder("main", "work", folder);
	const client = new Client(`http://127.0.0.1:${h.pine.http!.port}`, h.pine.token);

	const fromFolder = await client.workspaceImage("main", "in-folder.png", "work");
	assert.ok(fromFolder && fromFolder.bytes.equals(folderOnlyPng), "serves relative path in conversation folder");

	const fromWorkspace = await client.workspaceImage("main", "mockups/in-workspace.png", "work");
	assert.ok(fromWorkspace && fromWorkspace.bytes.equals(workspaceOnlyPng), "falls back to workspace when absent from folder");

	const prefersFolder = await client.workspaceImage("main", "both.png", "work");
	assert.ok(prefersFolder && prefersFolder.bytes.equals(folderSharedPng), "prefers conversation folder when both contain the path");

	const absWorkspace = await client.workspaceImage("main", path.join(ws, "mockups", "in-workspace.png"), "work");
	assert.ok(absWorkspace && absWorkspace.bytes.equals(workspaceOnlyPng), "serves absolute path in workspace");

	const absFolder = await client.workspaceImage("main", path.join(folder, "in-folder.png"), "work");
	assert.ok(absFolder && absFolder.bytes.equals(folderOnlyPng), "serves absolute path in folder");

	// `/media/path` uses the same fallback so "Show in Finder" works for workspace pictures too.
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const mediaRes = await fetch(`${base}/media/path?target=${encodeURIComponent("/agents/main/image?path=mockups/in-workspace.png&session=work")}`, {
		headers: { authorization: `Bearer ${h.pine.token}` },
	});
	assert.equal(mediaRes.status, 200);
	assert.equal(((await mediaRes.json()) as { path: string }).path, fs.realpathSync(path.join(ws, "mockups", "in-workspace.png")));

	// Symlink escapes and traversal from either root remain refused.
	for (const bad of ["../outside/secret.png", "escape-folder.png", "escape-ws.png", path.join(outside, "secret.png")]) {
		assert.equal(await client.workspaceImage("main", bad, "work"), undefined, `refused: ${bad}`);
	}
});

test("pictures: safe, manual, and untrusted (~u) sessions stay confined to workspace, designs, and folder", async (t) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-pic-confined-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	const outsidePng = png(10, 10);
	const ownPng = png(4, 4);
	const folderPng = png(6, 6);
	const outsideFile = path.join(dir, "outside.png");
	const tildeFile = `~/${path.basename(dir)}/outside.png`;
	const folder = path.join(dir, "repo");
	fs.mkdirSync(folder);
	fs.writeFileSync(outsideFile, outsidePng);
	fs.writeFileSync(path.join(folder, "in-folder.png"), folderPng);

	const h = await harness({
		pine: { http: { port: 0 } },
		agents: {
			safe_a: { agent: { mode: "safe" } },
			manual_a: { agent: { mode: "manual" } },
			auto_a: { agent: { mode: "auto" } },
			bypass_a: { agent: { mode: "bypass" } },
		},
	});
	t.after(() => h.close());

	for (const id of ["safe_a", "manual_a", "auto_a", "bypass_a"]) {
		const ws = h.workspace(id);
		fs.writeFileSync(path.join(ws, "own.png"), ownPng);
		fs.symlinkSync(outsideFile, path.join(ws, "link.png"));
	}
	await h.pine.agents.setFolder("auto_a", "work", folder);

	const client = new Client(`http://127.0.0.1:${h.pine.http!.port}`, h.pine.token);
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const mediaStatus = async (agent: string, file: string, session?: string) => {
		const q = new URLSearchParams({ path: file, ...(session ? { session } : {}) });
		const target = `/agents/${agent}/image?${q.toString()}`;
		return (await fetch(`${base}/media/path?target=${encodeURIComponent(target)}`, { headers: { authorization: `Bearer ${h.pine.token}` } })).status;
	};

	// Safe and manual modes refuse outside files and symlinks out of {workspace, designs, folder}.
	for (const id of ["safe_a", "manual_a"]) {
		const own = await client.workspaceImage(id, "own.png", "main");
		assert.ok(own && own.bytes.equals(ownPng), `${id} serves workspace image`);
		for (const bad of [outsideFile, tildeFile, "link.png"]) {
			assert.equal(await client.workspaceImage(id, bad), undefined, `${id} (no session) refuses ${bad}`);
			assert.equal(await client.workspaceImage(id, bad, "main"), undefined, `${id} (main) refuses ${bad}`);
			assert.equal(await mediaStatus(id, bad, "main"), 404, `${id} /media/path refuses ${bad}`);
		}
	}

	// Untrusted (~u) sessions stay strictly confined even when the agent is in auto or bypass mode.
	for (const id of ["auto_a", "bypass_a"]) {
		const own = await client.workspaceImage(id, "own.png", "main~u");
		assert.ok(own && own.bytes.equals(ownPng), `${id} ~u still serves own workspace image`);
		for (const bad of [outsideFile, tildeFile, "link.png"]) {
			assert.equal(await client.workspaceImage(id, bad, "main~u"), undefined, `${id} ~u refuses ${bad}`);
			assert.equal(await mediaStatus(id, bad, "main~u"), 404, `${id} ~u /media/path refuses ${bad}`);
		}
	}
	// An untrusted ~u thread must not inherit the owner's open conversation folder either.
	assert.equal(await client.workspaceImage("auto_a", "in-folder.png", "work~u"), undefined, "work~u refuses owner folder image");

	// Per-session stricter mode caps (work~safe, work~manual) and untrusted ephemeral tasks (_t<id>) stay confined.
	for (const capped of ["work~safe", "work~manual"]) {
		for (const bad of [outsideFile, tildeFile, "link.png"]) {
			assert.equal(await client.workspaceImage("auto_a", bad, capped), undefined, `${capped} refuses ${bad}`);
		}
	}
	const untrustedTask = h.pine.agents.submit({ agent: "auto_a", prompt: mockMsg([{ text: "hi" }]), session: "new", trust: "untrusted" });
	await h.pine.agents.wait(untrustedTask.id);
	for (const bad of [outsideFile, tildeFile, "link.png"]) {
		assert.equal(await client.workspaceImage("auto_a", bad, `_t${untrustedTask.id}`), undefined, `untrusted _t task refuses ${bad}`);
	}
});

test("pictures: auto and bypass owner sessions serve account media while blocking pine home, dataDir, PINE_ROOT, other agents, symlinks, and non-media", async (t) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-pic-wide-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	const outsidePng = png(12, 12);
	const secretPng = png(6, 6);
	const outsideFile = path.join(dir, "outside.png");
	const tildeFile = `~/${path.basename(dir)}/outside.png`;
	const notesFile = path.join(dir, "notes.txt");
	const fakeFile = path.join(dir, "fake.png");
	const customOtherWs = path.join(dir, "custom-other-ws");
	fs.mkdirSync(customOtherWs);
	fs.writeFileSync(outsideFile, outsidePng);
	fs.writeFileSync(notesFile, "private notes outside workspace");
	fs.writeFileSync(fakeFile, "not a png at all");
	fs.writeFileSync(path.join(customOtherWs, "custom-secret.png"), secretPng);

	const h = await harness({
		pine: { http: { port: 0 } },
		agents: {
			dev: { agent: { mode: "auto" } },
			fast: { agent: { mode: "bypass" } },
			other: { agent: { mode: "auto" } },
			custom: { agent: { mode: "auto", workspace: customOtherWs } },
		},
	});
	t.after(() => h.close());

	const pineHomeEnv = path.join(h.home, ".env");
	const pineHomeJson = path.join(h.home, "pine.json");
	const pineHomePic = path.join(h.home, "home-pic.png");
	const dataDirPic = path.join(h.home, "data", "data-pic.png");
	const otherWsPic = path.join(h.workspace("other"), "other-pic.png");
	const otherDesignsDir = path.join(h.home, "agents", "other", "designs");
	const otherDesignsPic = path.join(otherDesignsDir, "other-design.png");
	const pineRootPic = path.join(PINE_ROOT, "docs", "images", "logo.png");
	assert.ok(fs.existsSync(pineRootPic), "fixture PNG exists in PINE_ROOT");

	fs.writeFileSync(pineHomeEnv, "SECRET=1\n");
	fs.writeFileSync(pineHomePic, secretPng);
	fs.writeFileSync(dataDirPic, secretPng);
	fs.writeFileSync(otherWsPic, secretPng);
	fs.mkdirSync(otherDesignsDir, { recursive: true });
	fs.writeFileSync(otherDesignsPic, secretPng);

	// Symlinks pointing into blocked paths (both inside workspace and outside).
	const outsideLinkOther = path.join(dir, "ext-link-other.png");
	const outsideLinkHome = path.join(dir, "ext-link-home.png");
	fs.symlinkSync(otherWsPic, outsideLinkOther);
	fs.symlinkSync(pineHomePic, outsideLinkHome);

	for (const id of ["dev", "fast"]) {
		const ws = h.workspace(id);
		fs.symlinkSync(pineHomeJson, path.join(ws, "link-pine-json.png"));
		fs.symlinkSync(pineHomeEnv, path.join(ws, "link-env.png"));
		fs.symlinkSync(pineHomePic, path.join(ws, "link-home-pic.png"));
		fs.symlinkSync(dataDirPic, path.join(ws, "link-data-pic.png"));
		fs.symlinkSync(otherWsPic, path.join(ws, "link-other-ws.png"));
		fs.symlinkSync(path.join(customOtherWs, "custom-secret.png"), path.join(ws, "link-custom-other.png"));
		fs.symlinkSync(pineRootPic, path.join(ws, "link-pine-root.png"));
	}

	const client = new Client(`http://127.0.0.1:${h.pine.http!.port}`, h.pine.token);
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const askMediaPath = (agent: string, file: string, session = "main") => {
		const q = new URLSearchParams({ path: file, session });
		const target = `/agents/${agent}/image?${q.toString()}`;
		return fetch(`${base}/media/path?target=${encodeURIComponent(target)}`, { headers: { authorization: `Bearer ${h.pine.token}` } });
	};

	const blocked = [
		pineHomeJson,
		pineHomeEnv,
		pineHomePic,
		dataDirPic,
		otherWsPic,
		otherDesignsPic,
		path.join(customOtherWs, "custom-secret.png"),
		pineRootPic,
		outsideLinkOther,
		outsideLinkHome,
		"link-pine-json.png",
		"link-env.png",
		"link-home-pic.png",
		"link-data-pic.png",
		"link-other-ws.png",
		"link-custom-other.png",
		"link-pine-root.png",
		"../../pine.json",
		notesFile,
		fakeFile,
	];

	for (const id of ["dev", "fast"]) {
		// Real media outside workspace is served via absolute and ~/ paths, and resolves via /media/path.
		const absGot = await client.workspaceImage(id, outsideFile, "main");
		assert.ok(absGot && absGot.mime === "image/png" && absGot.bytes.equals(outsidePng), `${id} serves absolute outside.png`);
		const tildeGot = await client.workspaceImage(id, tildeFile, "main");
		assert.ok(tildeGot && tildeGot.mime === "image/png" && tildeGot.bytes.equals(outsidePng), `${id} serves ~/ outside.png`);
		const mediaRes = await askMediaPath(id, outsideFile, "main");
		assert.equal(mediaRes.status, 200, `${id} /media/path resolves outside.png`);
		assert.equal(((await mediaRes.json()) as { path: string }).path, outsideFile);

		// Pine home internals, dataDir, PINE_ROOT, other agents (Rule 15), symlinks into them, and non-media are strictly refused.
		for (const bad of blocked) {
			assert.equal(await client.workspaceImage(id, bad, "main"), undefined, `${id} refuses ${bad}`);
			assert.equal((await askMediaPath(id, bad, "main")).status, 404, `${id} /media/path refuses ${bad}`);
		}
	}
});
