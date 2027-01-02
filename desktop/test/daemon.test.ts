// What the app's main process asks the daemon for on the page's behalf (electron/daemon.ts), on a
// stand-in for the daemon on a loopback port. No window.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { callDaemon, cleanDownloadName, dispositionName, DOWNLOAD, downloadFromDaemon, followEvents, formatMediaRejection, isDownloadPath, MEDIA, mediaFromDaemon, type MediaRejection, pageCsp, suggestedDownloadName } from "../electron/daemon.ts";
import { createMediaUrls } from "../src/lib/media-urls.ts";

const TOKEN = "secret-token";
const seen: Array<{ method?: string; url?: string; auth?: string; body: string }> = [];
let server: http.Server;
let daemon: { base: string; token: string };

before(async () => {
	server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
			if (req.url === "/agents") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ id: "main" }]));
			if (req.url === "/echo") return void res.writeHead(201, { "content-type": "application/json" }).end(body);
			if (req.url === "/media/tool/pic") return void res.writeHead(200, { "content-type": "image/png" }).end("PNG");
			if (req.url === "/media/tool/page") return void res.writeHead(200, { "content-type": "text/html" }).end("<script></script>");
			if (req.url === "/media/tool/bad") return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "bad media request" }));
			if (req.url === "/artifacts/art_png_12345?inline=1") {
				return void res.writeHead(200, { "content-type": "image/png", "content-disposition": 'inline; filename="hero.png"' }).end("PNG");
			}
			if (req.url === "/artifacts/art_pdf_12345") {
				return void res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="report.pdf"' }).end("%PDF");
			}
			if (req.url === "/artifacts/art_html_12345") {
				return void res.writeHead(200, { "content-type": "text/html", "content-disposition": 'attachment; filename="evil.html"' }).end("<script>");
			}
			if (req.url === "/artifacts/art_svg_12345?inline=1") {
				return void res.writeHead(200, { "content-type": "image/svg+xml" }).end("<svg/>");
			}
			if (req.url === "/shares/remote/sh1/artifacts/art_bin_12345") {
				return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="bundle.gz"' }).end("GZ");
			}
			if (req.url === "/shares/remote/sh1/artifacts/art_png_12345?inline=1") {
				return void res.writeHead(200, { "content-type": "image/png", "content-disposition": 'inline; filename="hero.png"' }).end("PNG");
			}
			if (req.url === "/peers/mbp2/artifacts/art_peer_12345") {
				return void res.writeHead(200, { "content-type": "application/gzip", "content-disposition": 'attachment; filename="reel.gz"' }).end("GZP");
			}
			if (req.url === "/agents/main/image?path=clip.mp4&session=s1") {
				const clip = Buffer.from("0123456789");
				const range = req.headers.range;
				if (range === "bytes=2-5") {
					return void res.writeHead(206, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-range": "bytes 2-5/10", "content-length": "4" }).end(clip.subarray(2, 6));
				}
				if (range === "bytes=99-") {
					return void res.writeHead(416, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-range": "bytes */10", "content-length": "0" }).end();
				}
				return void res.writeHead(200, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": String(clip.length) }).end(clip);
			}
			if (req.url === "/agents/legacy/view/download" && req.method === "POST") {
				return void res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
			}
			if (req.url === "/agents/legacy/image?path=reel.mp4&session=s1") {
				return void res.writeHead(200, { "content-type": "video/mp4" }).end("MP4DATA");
			}
			if (req.url === "/agents/legacy/view/file?path=notes.md&session=s1&max=2000000") {
				return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "hello legacy", size: 12, binary: false, truncated: false }));
			}
			if (req.url === "/agents/main/view/download" && req.method === "POST") {
				const parsed = JSON.parse(body || "{}");
				if (parsed.fail) return void res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: "too large" }));
				if (parsed.html) return void res.writeHead(200, { "content-type": "text/html" }).end("<b>no</b>");
				return void res.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="bundle.zip"; filename*=UTF-8''${encodeURIComponent("café.zip")}` }).end("PK");
			}
			if (req.url === "/home/download" && req.method === "POST") {
				return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="note.txt"' }).end("hi");
			}
			if (req.url === "/agents/main/design/export" && req.method === "POST") {
				const parsed = JSON.parse(body || "{}");
				if (parsed.format === "pdf") {
					return void res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="flyer.pdf"' }).end("%PDF-1.4");
				}
				return void res.writeHead(200, { "content-type": "image/png", "content-disposition": 'attachment; filename="flyer.png"' }).end("PNGDATA");
			}
			if (req.url === "/agents/main/export" && req.method === "POST") {
				return void res.writeHead(200, { "content-type": "application/zip", "content-disposition": 'attachment; filename="main.pine-agent.zip"' }).end("PK");
			}
			if (req.url?.startsWith("/events/stream")) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write('data: {"n":1}\n\n: comment\n\ndata: not json\n\n');
				res.write('data: {"n":2}\n\n');
				return;
			}
			res.writeHead(404).end();
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	daemon = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: TOKEN };
});
after(() => {
	server.closeAllConnections();
	server.close();
});

test("a call reaches the daemon with the token and returns its JSON", async () => {
	assert.deepEqual(await callDaemon(daemon, "GET", "/agents"), { ok: true, status: 200, data: [{ id: "main" }] });
	assert.equal(seen.at(-1)?.auth, `Bearer ${TOKEN}`);
	assert.deepEqual(await callDaemon(daemon, "POST", "/echo", { a: 1 }), { ok: true, status: 201, data: { a: 1 } });
});

test("a call that is not one of the control API reaches nothing", async () => {
	const before = seen.length;
	for (const [method, url] of [["DELETE", "/agents"], ["GET", "//evil.example/x"], ["GET", "agents"], ["GET", 42]] as const) {
		const r = await callDaemon(daemon, method, url as string);
		assert.equal(r.status, 400);
	}
	assert.equal((await callDaemon(undefined, "GET", "/agents")).status, 503);
	assert.equal(seen.length, before);
});

test("media: only the listed paths, and only what is drawn or played", async () => {
	assert.ok(MEDIA.some((m) => m.test("/media/tool/pic")));
	assert.ok(MEDIA.some((m) => m.test("/agents/main/design/asset")));
	// pine's home is reached as media by its one media path, never by the paths that read a file or a folder as data.
	assert.ok(MEDIA.some((m) => m.test("/home/media")));
	for (const p of ["/home/file", "/home/tree", "/home/media/x", "/home"]) assert.ok(!MEDIA.some((m) => m.test(p)), p);
	const ok = await mediaFromDaemon(daemon, "GET", "/media/tool/pic", "");
	assert.equal(ok.status, 200);
	assert.equal(await ok.text(), "PNG");
	assert.equal((await mediaFromDaemon(daemon, "GET", "/agents", "")).status, 404);
	assert.equal((await mediaFromDaemon(daemon, "POST", "/media/tool/pic", "")).status, 404);
	assert.equal((await mediaFromDaemon(daemon, "GET", "/media/tool/page", "")).status, 415);
});

test("the event stream comes in batches, malformed frames skipped", async () => {
	const abort = new AbortController();
	const got: unknown[] = [];
	const up: boolean[] = [];
	await new Promise<void>((done) => {
		followEvents(daemon, abort.signal, {
			batch: (events) => {
				got.push(...events);
				if (got.length === 2) done();
			},
			connection: (on) => up.push(on),
		});
	});
	abort.abort();
	assert.deepEqual(got, [{ n: 1 }, { n: 2 }]);
	assert.deepEqual(up, [true]);
});

test("the page's CSP loads nothing from the web, and names the media source it is given", () => {
	assert.match(pageCsp(), /img-src 'self' data: blob: pine-media:/);
	assert.match(pageCsp(), /connect-src 'self'(;|$)/);
	// Served from the page's own origin (the preview), media need no source of their own.
	const dev = pageCsp({ media: [], connect: ["ws://localhost:5173"] });
	assert.match(dev, /media-src 'self' blob:;/);
	assert.match(dev, /connect-src 'self' ws:\/\/localhost:5173/);
	assert.doesNotMatch(dev, /pine-media:/);
	assert.match(pageCsp({ script: ["'nonce-abc'"] }), /script-src 'self' 'nonce-abc';/);
});

test("download: only allowed download endpoints, binary/zip content types, and safe filenames", async () => {
	assert.ok(DOWNLOAD.some((r) => r.test("/agents/main/view/download")));
	assert.ok(isDownloadPath("/agents/main/view/download"));
	assert.ok(isDownloadPath("/agents/main/design/export"));
	assert.ok(isDownloadPath("/agents/main/export"));
	assert.ok(isDownloadPath("/home/download"));
	for (const bad of ["/agents", "/home/file", "/agents/main/view/download?x=1", "/agents/../home/download", "/home/download\r\nX: 1", "//evil/home/download"]) {
		assert.equal(isDownloadPath(bad), false, bad);
		await assert.rejects(downloadFromDaemon(daemon, bad, {}), /not a download endpoint/);
	}

	const zip = await downloadFromDaemon(daemon, "/agents/main/view/download", { session: "main", paths: ["a", "b"] });
	assert.equal(zip.filename, "café.zip");
	assert.equal(zip.contentType, "application/zip");
	assert.equal(await zip.response.text(), "PK");

	const home = await downloadFromDaemon(daemon, "/home/download", { path: "note.txt" });
	assert.equal(home.filename, "note.txt");
	assert.equal(await home.response.text(), "hi");

	const pdf = await downloadFromDaemon(daemon, "/agents/main/design/export", { workspace: "ws", file: "flyer.html", format: "pdf" });
	assert.equal(pdf.filename, "flyer.pdf");
	assert.equal(pdf.contentType, "application/pdf");
	assert.equal(await pdf.response.text(), "%PDF-1.4");

	const png = await downloadFromDaemon(daemon, "/agents/main/design/export", { workspace: "ws", file: "flyer.html", format: "png" });
	assert.equal(png.filename, "flyer.png");
	assert.equal(png.contentType, "image/png");
	assert.equal(await png.response.text(), "PNGDATA");

	const bundle = await downloadFromDaemon(daemon, "/agents/main/export", { format: "zip" });
	assert.equal(bundle.filename, "main.pine-agent.zip");
	assert.equal(bundle.contentType, "application/zip");
	assert.equal(await bundle.response.text(), "PK");

	await assert.rejects(downloadFromDaemon(daemon, "/agents/main/view/download", { fail: true }), /too large/);
	await assert.rejects(downloadFromDaemon(daemon, "/agents/main/view/download", { html: true }), /downloadable file/);

	assert.equal(cleanDownloadName("../../etc/passwd"), "passwd");
	assert.equal(cleanDownloadName(".."), "download");
	assert.equal(dispositionName('attachment; filename="../evil.bin"'), "evil.bin");
	assert.equal(suggestedDownloadName(["src/a.ts"], () => false, "/proj"), "a.ts");
	assert.equal(suggestedDownloadName(["src"], (p) => p === "src", "/proj"), "src.zip");
	assert.equal(suggestedDownloadName(["src", "src/a.ts"], (p) => p === "src", "/proj"), "src.zip");
	assert.equal(suggestedDownloadName(["docs/a.md", "docs/b.md"], () => false, "/proj"), "docs.zip");
	assert.equal(suggestedDownloadName(["src/a.ts", "README.md"], () => false, "/proj"), "proj.zip");
});

test("mediaFromDaemon forwards Range requests (206, 416, Accept-Ranges, Content-Range, HEAD)", async () => {
	const part = await mediaFromDaemon(daemon, "GET", "/agents/main/image", "?path=clip.mp4&session=s1", "bytes=2-5");
	assert.equal(part.status, 206);
	assert.equal(part.headers.get("accept-ranges"), "bytes");
	assert.equal(part.headers.get("content-range"), "bytes 2-5/10");
	assert.equal(part.headers.get("content-length"), "4");
	assert.equal(await part.text(), "2345");

	const oob = await mediaFromDaemon(daemon, "GET", "/agents/main/image", "?path=clip.mp4&session=s1", "bytes=99-");
	assert.equal(oob.status, 416);
	assert.equal(oob.headers.get("content-range"), "bytes */10");

	const head = await mediaFromDaemon(daemon, "HEAD", "/agents/main/image", "?path=clip.mp4&session=s1");
	assert.equal(head.status, 200);
	assert.equal(head.headers.get("accept-ranges"), "bytes");
	assert.equal(head.headers.get("content-length"), "10");
	assert.equal(await head.text(), "");
});

test("downloadFromDaemon falls back to media/file endpoints on older daemons and explains multi-select", async () => {
	const media = await downloadFromDaemon(daemon, "/agents/legacy/view/download", { session: "s1", paths: ["reel.mp4"] });
	assert.equal(media.filename, "reel.mp4");
	assert.equal(await media.response.text(), "MP4DATA");

	const text = await downloadFromDaemon(daemon, "/agents/legacy/view/download", { session: "s1", paths: ["notes.md"] });
	assert.equal(text.filename, "notes.md");
	assert.equal(await text.response.text(), "hello legacy");

	await assert.rejects(downloadFromDaemon(daemon, "/agents/legacy/view/download", { session: "s1", paths: ["a.txt", "b.txt"] }), /pine update/i);
});

test("mediaFromDaemon serves conversation artifact previews & safe attachments while blocking active MIME", async () => {
	assert.ok(MEDIA.some((m) => m.test("/artifacts/art_png_12345")));
	assert.ok(!MEDIA.some((m) => m.test("/artifacts/short")));
	assert.ok(!MEDIA.some((m) => m.test("/artifacts/../../etc/passwd")));

	const img = await mediaFromDaemon(daemon, "GET", "/artifacts/art_png_12345", "?inline=1");
	assert.equal(img.status, 200);
	assert.equal(img.headers.get("content-type"), "image/png");
	assert.equal(img.headers.get("x-content-type-options"), "nosniff");
	assert.equal(await img.text(), "PNG");

	const pdf = await mediaFromDaemon(daemon, "GET", "/artifacts/art_pdf_12345", "");
	assert.equal(pdf.status, 200);
	assert.equal(pdf.headers.get("content-type"), "application/pdf");
	assert.match(pdf.headers.get("content-disposition") ?? "", /^attachment;/);
	assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
	assert.equal(await pdf.text(), "%PDF");

	// Active HTML/SVG MIME is rejected with 415 even on artifact routes.
	assert.equal((await mediaFromDaemon(daemon, "GET", "/artifacts/art_html_12345", "")).status, 415);
	assert.equal((await mediaFromDaemon(daemon, "GET", "/artifacts/art_svg_12345", "?inline=1")).status, 415);

	// Remote shared-room artifact route follows the same safe preview & attachment rules.
	assert.ok(MEDIA.some((m) => m.test("/shares/remote/sh1/artifacts/art_bin_12345")));
	const remotePng = await mediaFromDaemon(daemon, "GET", "/shares/remote/sh1/artifacts/art_png_12345", "?inline=1");
	assert.equal(remotePng.status, 200);
	assert.equal(remotePng.headers.get("content-type"), "image/png");
	const remoteBin = await mediaFromDaemon(daemon, "GET", "/shares/remote/sh1/artifacts/art_bin_12345", "");
	assert.equal(remoteBin.status, 200);
	assert.match(remoteBin.headers.get("content-disposition") ?? "", /^attachment;/);
	assert.equal(remoteBin.headers.get("x-content-type-options"), "nosniff");
	assert.equal(await remoteBin.text(), "GZ");

	// Peer A2A artifact route follows the same safe attachment rules.
	assert.ok(MEDIA.some((m) => m.test("/peers/mbp2/artifacts/art_peer_12345")));
	const peerBin = await mediaFromDaemon(daemon, "GET", "/peers/mbp2/artifacts/art_peer_12345", "");
	assert.equal(peerBin.status, 200);
	assert.match(peerBin.headers.get("content-disposition") ?? "", /^attachment;/);
	assert.equal(peerBin.headers.get("x-content-type-options"), "nosniff");
	assert.equal(await peerBin.text(), "GZP");
});

test("every media.* URL factory matches the MEDIA allowlist", () => {
	const BASE = "pine-media://daemon";
	const urls = createMediaUrls(BASE);
	const samples: Record<keyof typeof urls, string[]> = {
		browser: [urls.browser("main", "s1", 1), urls.browser("dev@mm", "s1", 2)],
		computer: [urls.computer("main", "s1", 1), urls.computer("dev@mm", "s1", 2)],
		simulator: [urls.simulator("main", "s1", 1), urls.simulator("dev@mm", "s1", 2)],
		simulatorChrome: [urls.simulatorChrome("main", "s1", "phone11"), urls.simulatorChrome("dev@mm", "s1", "tablet5")],
		tool: [urls.tool("pic"), urls.tool("pic", "mm")],
		share: [urls.share("abcdefgh12.png"), urls.share("abcdefgh12.png", "mm")],
		task: [urls.task(1, 0), urls.task(1, 0, "mm")],
		workspace: [urls.workspace("main", "pic.png", "s1"), urls.workspace("dev@mm", "pic.png", "s1", "/tmp")],
		home: [urls.home("pic.png")],
		designAsset: [urls.designAsset("main", "ws", "frame.png", 1, { session: "s1", scope: "session" }), urls.designAsset("dev@mm", "ws", "frame.png")],
		remoteShare: [urls.remoteShare("sh1", "ref1")],
		artifact: [urls.artifact("art_12345678"), urls.artifact("art_12345678", true)],
		remoteShareArtifact: [urls.remoteShareArtifact("sh1", "art_12345678"), urls.remoteShareArtifact("sh1", "art_12345678", true)],
		peerArtifact: [urls.peerArtifact("mbp2", "art_12345678"), urls.peerArtifact("mbp2", "art_12345678", true)],
	};
	assert.deepEqual(Object.keys(samples).sort(), Object.keys(urls).sort());
	for (const [name, list] of Object.entries(samples)) {
		for (const full of list) {
			assert.ok(full.startsWith(`${BASE}/`), `${name}: expected ${BASE}/ prefix, got ${full}`);
			const pathname = full.slice(BASE.length).split("?", 1)[0];
			assert.ok(MEDIA.some((re) => re.test(pathname)), `${name}: ${pathname} is not in MEDIA allowlist`);
		}
	}
});

test("mediaFromDaemon reports masked upstream/allowlist/MIME rejections to onReject", async () => {
	const events: MediaRejection[] = [];
	const onReject = (info: MediaRejection) => events.push(info);

	assert.equal((await mediaFromDaemon(daemon, "GET", "/media/tool/bad", "", undefined, undefined, onReject)).status, 404);
	assert.equal((await mediaFromDaemon(daemon, "GET", "/agents", "", undefined, undefined, onReject)).status, 404);
	assert.equal((await mediaFromDaemon(daemon, "GET", "/media/tool/page", "", undefined, undefined, onReject)).status, 415);

	assert.equal(events.length, 3);
	assert.equal(events[0].reason, "upstream");
	assert.equal(events[0].upstreamStatus, 400);
	assert.match(events[0].detail ?? "", /bad media request/);
	assert.match(formatMediaRejection(events[0]), /^upstream upstream=400 \/media\/tool\/bad /);
	assert.equal(events[1].reason, "not-allowed");
	assert.equal(events[2].reason, "mime");
	assert.equal(events[2].detail, "text/html");
});
