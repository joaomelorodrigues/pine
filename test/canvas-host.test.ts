// Tier 1 pure-Node security boundary tests for Canvas host bridges (`src/canvas-host.ts`):
// - Guest & guestModified provenance disables host bridges.
// - Control port stays closed even in bypass; cloud metadata stays closed outside bypass.
// - Mode matrix (bypass / auto / safe / manual / plan) and saved `permissions` rules (last match wins).
// - Hard Red Lines on `canvas:exec` and `canvas:fs` always prompt outside bypass.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	canvasCapabilitiesOf,
	evaluateCanvasExec,
	evaluateCanvasFs,
	evaluateCanvasNet,
	evaluateCanvasSecret,
} from "../src/canvas-host.ts";
import { httpTarget } from "../src/net.ts";
import type { PermissionRule } from "../src/permissions.ts";

const EMPTY = new Set<string>();

test("canvasCapabilitiesOf disables host bridges for guests and guest-modified versions", () => {
	assert.deepEqual(canvasCapabilitiesOf("auto", { owner: true }), {
		host: true,
		mode: "auto",
		net: true,
		exec: true,
		fs: true,
	});
	assert.equal(canvasCapabilitiesOf("bypass", { owner: false }).host, false);
	assert.equal(canvasCapabilitiesOf("bypass", { owner: true, guestModified: true }).host, false);
	assert.equal(canvasCapabilitiesOf("auto", { owner: true, guestModified: true }).exec, false);
});

test("evaluateCanvasNet enforces control port, cloud metadata, mode matrix, and permission rules", () => {
	const pub = httpTarget("https://api.github.com/repos/pmndre/pine")!;
	const loopback = httpTarget("http://127.0.0.1:3000/api")!;
	const control = httpTarget("http://127.0.0.1:7777/agents")!;
	const lan = httpTarget("https://192.168.1.10:8006/api2/json")!;
	const meta = httpTarget("http://169.254.169.254/latest/meta-data/")!;

	// Control port is denied even in bypass.
	assert.equal(evaluateCanvasNet({ mode: "bypass", rules: [], target: control, method: "GET", controlPort: 7777, allowedKeys: EMPTY }).decision, "deny");
	// Cloud metadata is denied outside bypass.
	assert.equal(evaluateCanvasNet({ mode: "auto", rules: [], target: meta, method: "GET", allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasNet({ mode: "bypass", rules: [], target: meta, method: "GET", allowedKeys: EMPTY }).decision, "allow");

	// auto: public & loopback run; LAN asks with persist offer.
	assert.equal(evaluateCanvasNet({ mode: "auto", rules: [], target: pub, method: "POST", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasNet({ mode: "auto", rules: [], target: loopback, method: "GET", allowedKeys: EMPTY }).decision, "allow");
	const lanAuto = evaluateCanvasNet({ mode: "auto", rules: [], target: lan, method: "GET", allowedKeys: EMPTY });
	assert.equal(lanAuto.decision, "ask");
	assert.equal(lanAuto.persist?.action, "canvas:net");
	assert.equal(lanAuto.persist?.target, "192.168.1.10:8006");

	// safe & manual ask for public hosts; plan allows GET only and refuses POST/LAN.
	assert.equal(evaluateCanvasNet({ mode: "safe", rules: [], target: pub, method: "GET", allowedKeys: EMPTY }).decision, "ask");
	assert.equal(evaluateCanvasNet({ mode: "manual", rules: [], target: pub, method: "GET", allowedKeys: EMPTY }).decision, "ask");
	assert.equal(evaluateCanvasNet({ mode: "plan", rules: [], target: pub, method: "GET", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasNet({ mode: "plan", rules: [], target: pub, method: "POST", allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasNet({ mode: "plan", rules: [], target: lan, method: "GET", allowedKeys: EMPTY }).decision, "deny");

	// Permission rules (case-insensitive host matching, last match wins).
	const rules: PermissionRule[] = [
		{ action: "canvas:net", target: "192.168.1.*:8006", effect: "allow" },
		{ action: "canvas:net", target: "API.GITHUB.COM:443", effect: "deny" },
	];
	assert.equal(evaluateCanvasNet({ mode: "auto", rules, target: lan, method: "GET", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasNet({ mode: "auto", rules, target: pub, method: "GET", allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasNet({ mode: "bypass", rules, target: pub, method: "GET", allowedKeys: EMPTY }).decision, "allow");
});

test("evaluateCanvasSecret gates sealed .env headers per secret@host:port", () => {
	const ask = evaluateCanvasSecret({ mode: "auto", rules: [], secretName: "PROXMOX_TOKEN", targetKey: "192.168.1.10:8006", allowedKeys: EMPTY });
	assert.equal(ask.decision, "ask");
	assert.equal(ask.persist?.target, "PROXMOX_TOKEN@192.168.1.10:8006");

	const allowed: PermissionRule[] = [{ action: "canvas:secret", target: "PROXMOX_TOKEN@192.168.1.10:8006", effect: "allow" }];
	assert.equal(evaluateCanvasSecret({ mode: "auto", rules: allowed, secretName: "PROXMOX_TOKEN", targetKey: "192.168.1.10:8006", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasSecret({ mode: "auto", rules: allowed, secretName: "PROXMOX_TOKEN", targetKey: "evil.example:443", allowedKeys: EMPTY }).decision, "ask");
	assert.equal(evaluateCanvasSecret({ mode: "auto", rules: [], secretName: "bad-name!", targetKey: "example.com:443", allowedKeys: EMPTY }).decision, "deny");
});

test("evaluateCanvasExec enforces read-only vs mutating, Hard Red Lines, pineOwn, and permission rules", () => {
	// Read-only commands run in auto/safe/plan; mutating asks in auto/safe and is refused in plan.
	assert.equal(evaluateCanvasExec({ mode: "auto", rules: [], command: "df -h", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasExec({ mode: "safe", rules: [], command: "git status", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasExec({ mode: "plan", rules: [], command: "ps aux", allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasExec({ mode: "manual", rules: [], command: "df -h", allowedKeys: EMPTY }).decision, "ask");

	const mutAuto = evaluateCanvasExec({ mode: "auto", rules: [], command: "docker restart nginx", allowedKeys: EMPTY });
	assert.equal(mutAuto.decision, "ask");
	assert.equal(mutAuto.persist?.action, "canvas:exec");
	assert.equal(mutAuto.persist?.target, "docker restart *");
	assert.equal(evaluateCanvasExec({ mode: "plan", rules: [], command: "docker restart nginx", allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasExec({ mode: "bypass", rules: [], command: "docker restart nginx", allowedKeys: EMPTY }).decision, "allow");

	// Hard Red Lines prompt with critical: true even if a broad allow rule exists; pineOwn denies outside bypass.
	const broadAllow: PermissionRule[] = [{ action: "canvas:exec", target: "*", effect: "allow" }];
	const redLine = evaluateCanvasExec({ mode: "auto", rules: broadAllow, command: "sudo rm -rf /", allowedKeys: EMPTY });
	assert.equal(redLine.decision, "ask");
	assert.equal(redLine.critical, true);
	assert.equal(evaluateCanvasExec({ mode: "auto", rules: broadAllow, command: "cat ~/.pine/.env", pineOwnReason: "part of pine itself", allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasExec({ mode: "bypass", rules: [], command: "sudo rm -rf /tmp/x", allowedKeys: EMPTY }).decision, "allow");
});

test("evaluateCanvasFs enforces workspace containment, protected paths, and modes", () => {
	assert.equal(evaluateCanvasFs({ mode: "safe", rules: [], op: "read", absPath: "/ws/a.txt", insideWorkspace: true, allowedKeys: EMPTY }).decision, "allow");
	assert.equal(evaluateCanvasFs({ mode: "safe", rules: [], op: "read", absPath: "/other/a.txt", insideWorkspace: false, allowedKeys: EMPTY }).decision, "ask");
	assert.equal(evaluateCanvasFs({ mode: "plan", rules: [], op: "write", absPath: "/ws/a.txt", insideWorkspace: true, allowedKeys: EMPTY }).decision, "deny");
	assert.equal(evaluateCanvasFs({ mode: "auto", rules: [], op: "write", absPath: "/ws/a.txt", insideWorkspace: true, checkPathReason: "closed", allowedKeys: EMPTY }).decision, "deny");

	const prot = evaluateCanvasFs({ mode: "auto", rules: [], op: "write", absPath: "/home/u/.ssh/authorized_keys", insideWorkspace: false, protectedPath: true, allowedKeys: EMPTY });
	assert.equal(prot.decision, "ask");
	assert.equal(prot.critical, true);
	assert.equal(evaluateCanvasFs({ mode: "bypass", rules: [], op: "write", absPath: "/home/u/.ssh/authorized_keys", insideWorkspace: false, protectedPath: true, allowedKeys: EMPTY }).decision, "allow");
});
