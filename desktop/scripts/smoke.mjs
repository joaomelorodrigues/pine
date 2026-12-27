// Headless bundle verification for a packed Pine app (no Electron GUI window, no browser, no Playwright).
// Copies the packed app outside the checkout and checks:
// - bundled Node & CLI launcher (`pine version` with stripped PATH)
// - bundled daemon starts and serves HTTP status on the bundled Node
// - native modules (`node-pty`, `sherpa-onnx-node`) load from `app.asar.unpacked` via ELECTRON_RUN_AS_NODE=1
// - `node-datachannel` loads from `resources/pine/node_modules` under the bundled daemon Node
// - macOS codesign signatures and prebuilt helpers
//   node scripts/smoke.mjs [release/mac-arm64/Pine.app | release/linux-unpacked | release/win-unpacked]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect } from "../electron/service.ts";

const root = path.resolve(import.meta.dirname, "..");
const system = process.platform;
const mac = system === "darwin";
const windows = system === "win32";

/** Where pack.mjs puts the app for this system and processor, and how its folder is laid out. */
const appName = process.env.PINE_APP_NAME?.trim() || "Pine";
const LAYOUT = {
	darwin: { packed: path.join(process.arch === "arm64" ? "mac-arm64" : "mac", `${appName}.app`), copy: `${appName}.app`, binary: `${appName}.app/Contents/MacOS/${appName}`, resources: `${appName}.app/Contents/Resources`, node: "node/bin/node" },
	linux: { packed: process.arch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked", copy: "Pine", binary: "Pine/pine-desktop", resources: "Pine/resources", node: "node/bin/node" },
	win32: { packed: process.arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked", copy: "Pine", binary: "Pine/Pine.exe", resources: "Pine/resources", node: "node/node.exe" },
}[system];
if (!LAYOUT) throw new Error(`The app is made for a Mac, Linux and Windows, not for ${system}.`);

const appDir = path.resolve(process.argv[2] ?? path.join(root, "release", LAYOUT.packed));
// Copied outside the checkout so a missing dependency cannot silently resolve from checkout node_modules.
const away = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-smoke-app-")));
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-smoke-")));

const binary = path.join(away, LAYOUT.binary);
const resources = path.join(away, LAYOUT.resources);
const ownNode = path.join(resources, LAYOUT.node);
const cleanEnv = { ...process.env, PINE_HOME: home, PINE_DESKTOP_DATA: path.join(home, "desktop-data") };
delete cleanEnv.PINE_CLI;
delete cleanEnv.PINE_NODE;

const write = (file, content) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, content));

let failed;
let daemon;
try {
	fs.cpSync(appDir, path.join(away, LAYOUT.copy), { recursive: true, verbatimSymlinks: true });
	write(path.join(home, "pine.json"), JSON.stringify({ http: { host: "127.0.0.1", port: 0 }, defaults: { mode: "safe", introduce: false } }));
	write(path.join(home, "agents", "main", "agent.json"), JSON.stringify({ description: "The main agent" }));
	write(path.join(home, "agents", "main", "workspace", "AGENTS.md"), "You are the main agent.\n");
	if (!fs.existsSync(binary)) throw new Error(`packed app binary not found: ${binary}`);
	if (!fs.existsSync(path.join(resources, "app.asar"))) throw new Error(`app.asar not found in ${resources}`);

	// 1. Verify node-pty loads from app.asar.unpacked under the app's own Electron binary.
	const ptyPath = execFileSync(binary, ["-e", `
		const pty = require(${JSON.stringify(path.join(resources, "app.asar", "node_modules", "node-pty"))});
		if (typeof pty.spawn !== "function") throw new Error("node-pty.spawn missing");
		console.log(require.resolve(${JSON.stringify(path.join(resources, "app.asar", "node_modules", "node-pty"))}));
	`], { encoding: "utf8", env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: "1" }, timeout: 30_000 }).trim();
	if (!ptyPath.includes("app.asar")) throw new Error(`node-pty loaded from outside the app: ${ptyPath}`);
	console.log("ok: node-pty loads from the packed app");

	// 2. Verify node-datachannel loads from resources/pine/node_modules under bundled Node, is signed (macOS), and exchanges a message.
	if (fs.existsSync(ownNode)) {
		const pineNdc = path.join(resources, "pine", "node_modules", "node-datachannel");
		const peered = execFileSync(ownNode, ["-e", `
			const ndc = require(${JSON.stringify(pineNdc)});
			const where = require.resolve(${JSON.stringify(pineNdc)});
			const a = new ndc.PeerConnection("a", { iceServers: [] });
			const b = new ndc.PeerConnection("b", { iceServers: [] });
			a.onLocalDescription((sdp, type) => b.setRemoteDescription(sdp, type));
			a.onLocalCandidate((c, mid) => b.addRemoteCandidate(c, mid));
			b.onLocalDescription((sdp, type) => a.setRemoteDescription(sdp, type));
			b.onLocalCandidate((c, mid) => a.addRemoteCandidate(c, mid));
			const end = (said) => { a.close(); b.close(); ndc.cleanup(); console.log(said); };
			const timer = setTimeout(() => end("no channel opened"), 15000);
			b.onDataChannel((dc) => dc.onMessage((m) => { clearTimeout(timer); dc.close(); end(String(m) + " " + where); }));
			const dc = a.createDataChannel("pine-control");
			dc.onOpen(() => dc.sendMessage("peered"));
		`], { encoding: "utf8", env: cleanEnv, timeout: 30_000 }).trim();
		if (!peered.startsWith("peered ")) throw new Error(`node-datachannel in resources/pine said: ${peered.slice(0, 400)}`);
		const bindings = path.join(resources, "pine", "node_modules", "@node-datachannel");
		const kinds = fs.existsSync(bindings) ? fs.readdirSync(bindings) : [];
		if (kinds.length !== 1 || !fs.existsSync(path.join(bindings, kinds[0], "node_datachannel.node"))) throw new Error(`node-datachannel binaries in resources/pine: ${kinds.join(", ") || "none"}`);
		if (mac) execFileSync("/usr/bin/codesign", ["--verify", "--strict", path.join(bindings, kinds[0], "node_datachannel.node")]);
		if (!peered.includes(path.join(resources, "pine"))) throw new Error(`node-datachannel loaded from outside resources/pine: ${peered}`);
		console.log(`ok: node-datachannel loads in resources/pine under bundled Node${mac ? " and signed" : ""}, and two peers pass a message`);
	}

	// 2b. Verify sherpa-onnx-node loads from app.asar.unpacked under the app's Electron binary (and is signed on macOS).
	const sherpaPlatform = `${windows ? "win" : system}-${process.arch}`;
	const sherpaWhere = execFileSync(binary, ["-e", `
		const s = require(${JSON.stringify(path.join(resources, "app.asar", "node_modules", "sherpa-onnx-node"))});
		if (typeof s.OfflineTts?.createAsync !== "function" || typeof s.GenerationConfig !== "function") throw new Error("sherpa-onnx-node TTS API missing");
		console.log(require.resolve(${JSON.stringify(path.join(resources, "app.asar", "node_modules", "sherpa-onnx-node"))}));
	`], { encoding: "utf8", env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: "1" }, timeout: 30_000 }).trim();
	if (!sherpaWhere.includes("app.asar")) throw new Error(`sherpa-onnx-node loaded from outside the app: ${sherpaWhere}`);
	const sherpaBinDir = path.join(resources, "app.asar.unpacked", "node_modules", `sherpa-onnx-${sherpaPlatform}`);
	if (!fs.existsSync(path.join(sherpaBinDir, "sherpa-onnx.node"))) throw new Error(`sherpa-onnx native addon missing outside archive: ${sherpaBinDir}`);
	if (mac) {
		for (const f of fs.readdirSync(sherpaBinDir)) {
			if (f.endsWith(".node") || f.endsWith(".dylib")) {
				execFileSync("/usr/bin/codesign", ["--verify", "--strict", path.join(sherpaBinDir, f)]);
			}
		}
	}
	console.log(`ok: sherpa-onnx-node loads in the app, outside the archive${mac ? " and signed" : ""}`);

	// 3. Verify bundled Node, pine CLI launcher, bundled daemon HTTP startup, and macOS prebuilt helpers.
	if (fs.existsSync(ownNode)) {
		let said;
		if (windows) {
			const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
			said = execFileSync(`"${path.join(resources, "bin", "pine.cmd")}" version`, { encoding: "utf8", shell: true, env: { PATH: system32, SystemRoot: process.env.SystemRoot ?? "C:\\Windows", USERPROFILE: home, HOME: home, PINE_HOME: home } }).trim();
		} else {
			const link = path.join(home, "bin-link");
			fs.symlinkSync(path.join(resources, "bin", "pine"), link);
			said = execFileSync(link, ["version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home, PINE_HOME: home } }).trim();
		}
		if (!/\d+\.\d+\.\d+/.test(said)) throw new Error(`"pine version" through the launcher said: ${said.slice(0, 200)}`);

		// Use the app's service handshake and shutdown, with both programs from the copied bundle.
		daemon = await connect({
			argv: [ownNode, path.join(resources, "pine", "bin", "pine.js")],
			env: { ...cleanEnv, PINE_SKIP_DOWNLOADS: "1" },
			from: "the app",
		}, { home });
		const res = await fetch(`${daemon.base}/status`, { headers: { authorization: `Bearer ${daemon.token}` }, signal: AbortSignal.timeout(15_000) });
		await res.body?.cancel();
		if (res.status !== 200) throw new Error(`bundled daemon /status returned ${res.status}`);

		// Verify macOS prebuilt helpers are found inside resources/pine and properly codesigned.
		const found = !mac ? [] : execFileSync(ownNode, ["--input-type=module", "-e", `
			const [root, dir] = process.argv.slice(1);
			const at = (f) => import(root + "/" + f);
			console.log(await (await at("src/tui/voice.js")).buildVoice(dir));
			console.log(await (await at("mcp/computer.js")).buildHelper(dir));
			console.log(await (await at("src/sources/system.js")).buildHelper(dir));
		`, path.join(resources, "pine"), path.join(home, "built-here")], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home } }).trim().split("\n");
		const stray = found.filter((f) => !f.startsWith(path.join(resources, "pine") + path.sep));
		if ((mac && found.length !== 3) || stray.length) throw new Error(`pine did not find the helpers the app carries: ${found.join(", ")}`);
		if (mac) for (const f of found) execFileSync("/usr/bin/codesign", ["--verify", "--strict", f]);
		console.log(`ok: bundled daemon runs on bundled Node; ${said} through ${windows ? "pine.cmd" : "a link"}${mac ? "; the three helpers are the app's" : ""}`);
	}
} catch (e) {
	failed = e;
} finally {
	await daemon?.stop();
	for (const dir of [home, away]) {
		try {
			fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
		} catch (e) {
			console.log(`left ${dir} (${e.code})`);
		}
	}
}
if (failed) {
	console.error(`failed: ${failed.message}`);
	process.exit(1);
}
