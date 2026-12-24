import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { grantLogin, loginCall, loginFits, loginRefusal, offerLoginKey, takeLogin, withoutSecrets } from "../src/browser-login.ts";
import { newerBw, newestBw, Vault, type VaultProvider } from "../src/vault.ts";
import { toolAllowed } from "../mcp/browser.ts";
import { harness, mockMsg } from "./support/harness.ts";

const PASSWORD = "pa$$ w\"ord<1>&é";
const temp = (t: { after(fn: () => void): void }) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-vault-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
};

test("vault: a login fits its own host and what is below it, with the same scheme and port, and nothing that only looks like it", () => {
	const fits = (uri: string, page: string, match?: number) => loginFits([{ uri, match }], page);
	for (const [uri, page] of [["https://example.com", "https://example.com/login"], ["example.com", "https://accounts.example.com/"], ["https://www.example.com/x", "https://example.com/"], ["https://example.com:8443", "https://example.com:8443/"], ["http://127.0.0.1:3000", "http://127.0.0.1:3000/login"]]) assert.ok(fits(uri, page), `${uri} ${page}`);
	for (const [uri, page] of [
		["https://example.com", "http://example.com/"],
		["http://example.com", "http://example.com/"],
		["https://example.com", "https://example.com.evil.net/"],
		["https://example.com", "https://evilexample.com/"],
		["https://example.com", "https://example.com:8443/"],
		["https://example.com", "https://example.com@evil.net/"],
		["https://a.example.com", "https://b.example.com/"],
		["https://a.example.com", "https://example.com/"],
		["com", "https://example.com/"],
		["https://10.0.0.1", "https://1.10.0.0.1/"],
		["", "https://example.com/"],
		["https://example.com", "about:blank"],
	]) assert.ok(!fits(uri, page), `${uri} ${page}`);
	assert.ok(!fits("https://example.com", "https://a.example.com/", 1), "the host alone");
	assert.ok(fits("https://example.com/a", "https://example.com/a/b", 2) && !fits("https://example.com/a", "https://example.com/b", 2));
	assert.ok(!fits("https://example.com", "https://example.com/", 5) && !fits(".*", "https://example.com/", 4));
});

test("vault: nothing is filled in once the page moved on, or where the field lies in a frame of another site", () => {
	const origin = "https://example.com";
	const why = (page: string, ...frames: string[]) => loginRefusal(origin, page, frames, "password field");
	assert.equal(why(`${origin}/a`, `${origin}/b`, "about:srcdoc", `${origin}/a`), undefined);
	assert.ok(why("https://evil.example/", `${origin}/b`) && why("http://example.com/", "http://example.com/"));
	assert.ok(why(`${origin}/a`, "https://evil.example/f", `${origin}/a`) && why(`${origin}/a`, "data:text/html,x", `${origin}/a`));
});

test("vault: a login is left sealed, for one browser, one call and one use", (t) => {
	const dir = temp(t);
	const call = loginCall({ username: "e1", password: "e2" });
	const grant = { origin: "https://example.com", username: "joe", password: PASSWORD };
	assert.throws(() => grantLogin(dir, call, grant), /not ready/);
	const key = offerLoginKey(dir);
	grantLogin(dir, call, grant);
	for (const name of fs.readdirSync(dir)) {
		const text = fs.readFileSync(path.join(dir, name), "utf8");
		assert.ok(!text.includes("PRIVATE") && !text.includes("joe") && !text.includes(JSON.stringify(PASSWORD).slice(1, -1)), name);
	}
	assert.equal(takeLogin(dir, { ...call, password: "e3" }, key), undefined, "another field");
	assert.deepEqual(takeLogin(dir, call, key), grant);
	assert.equal(takeLogin(dir, call, key), undefined, "a yes is used up");
	grantLogin(dir, call, grant);
	assert.equal(takeLogin(dir, call, offerLoginKey(temp(t))), undefined, "another browser");
	assert.throws(() => loginCall({ password: "hunter2" }), /not a reference/);
	assert.throws(() => loginCall({ login: "joe" }), /references of the fields/);
});

test("vault: no answer repeats a password, however the page wrote it, and no agent that runs code in the page gets the tool", () => {
	const forms = [PASSWORD, JSON.stringify(PASSWORD), encodeURIComponent(PASSWORD), encodeURIComponent(PASSWORD).replace(/%20/g, "+"), Buffer.from(PASSWORD).toString("base64"), 'pa$$ w"ord&lt;1&gt;&amp;é'];
	const said = withoutSecrets(forms.join("\n"), [PASSWORD]);
	assert.deepEqual(said.split("\n"), ["[password]", '"[password]"', "[password]", "[password]", "[password]", "[password]"]);
	assert.ok(toolAllowed("browser_login", { window: true, loginDir: "/l" }));
	assert.ok(!toolAllowed("browser_login", { loginDir: "/l" }) && !toolAllowed("browser_login", { window: true }) && !toolAllowed("browser_login", { window: true, loginDir: "/l", tools: "all" }));
	assert.ok(toolAllowed("browser_login", { window: true, loginDir: "/l", tools: "all", block: ["browser_evaluate"] }));
});

test("vault: a newer version of the vault's program is a finished release with a checksum for this computer", () => {
	const rel = (version: string, o: Record<string, unknown> = {}, asset: Record<string, unknown> = {}) => ({ tag_name: `cli-v${version}`, assets: [{ name: `bw-oss-macos-${version}.zip`, size: 5, digest: `sha256:${"a".repeat(64)}`, ...asset }], ...o });
	assert.ok(newerBw("2026.12.0", "2026.11.9") && newerBw("2027.1.0", "2026.12.0") && !newerBw("2026.11.2", "2026.11.2") && !newerBw("2026.9.0", "2026.11.0"));
	const all = [rel("2027.3.0", { prerelease: true }), rel("2027.2.0", {}, { digest: null }), { ...rel("2027.4.0"), tag_name: "desktop-v2027.4.0" }, rel("2027.1.0/../x"), rel("2026.9.0"), rel("2026.12.0"), rel("2026.11.2")];
	assert.equal(newestBw(all, "macos")?.version, "2026.12.0");
	assert.equal(newestBw(all, "linux"), undefined);
	assert.equal(newestBw({ message: "rate limit" }, "macos"), undefined);
});

test("vault: the owner is asked with the site and the account, a saved yes holds for both, and the agent never sees the password", async (t) => {
	const h = await harness({ pine: { mcp: { browser: { pine: "browser", options: { executablePath: "/nonexistent/browser" } } } }, agents: { main: { agent: { mode: "auto", untrusted: { mcp: ["browser"] } } } } });
	t.after(() => h.close());
	let open = true;
	const logins = ["joe", "ann"].map((username) => ({ id: username, name: `Site of ${username}`, username, uris: [{ uri: username === "joe" ? "https://example.com" : "https://other.example" }] }));
	const fake: VaultProvider = { missing: () => undefined, download: () => undefined, version: async () => ({ version: "1" }), update: async () => {}, connect: async () => {}, unlock: async () => {}, lock: () => void (open = false), forget: async () => {}, get open() { return open; }, sync: async () => {}, places: async () => [{ id: "p1", name: "Pine", kind: "folder", logins: 2 }, { id: "p2", name: "Bank", kind: "folder", logins: 1 }], logins: async (places) => (places.includes("p1") ? logins : []), password: async () => PASSWORD };
	const vault = new Vault(h.pine.cfg.dataDir, { warn() {} } as any, fake);
	await vault.connect({ server: "https://vault.example", email: "me@example.com", password: "master" });
	assert.ok(!fs.readFileSync(path.join(h.pine.cfg.dataDir, "vault", "vault.json"), "utf8").includes("master"));
	h.pine.agents.vault = vault;
	let url = "https://example.com/login";
	(h.pine.agents as any).views.state = async () => ({ open: true, tabs: [{ title: "", url }], current: 0, window: false, scale: 1 });
	const asked: any[] = [];
	let allow = false;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow, "test", false, undefined, allow);
	});
	const login = async (args: Record<string, unknown> = {}, trust = "owner") => {
		await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [{ name: "mcp__browser__browser_login", args: { username: "e1", password: "e2", ...args } }] }]), trust } as any);
		return h.toolResults().at(-1)!;
	};
	assert.match(await login(), /has not chosen/, "a vault that was just connected gives nothing away");
	await assert.rejects(vault.choose("p9", true), /no such vault, folder or collection/);
	await vault.choose("p2", true);
	assert.match(await login(), /no login for example\.com/, "a login of a place that is not turned on");
	await vault.choose("p1", true);
	assert.match(await login(), /not approved/);
	assert.ok(asked[0].summary.includes("example.com") && asked[0].summary.includes("joe"), asked[0].summary);
	assert.deepEqual(asked[0].persist, { action: "browser:login", target: "example.com as joe", label: "logins on example.com as joe" });
	allow = true;
	await login();
	assert.equal(asked.length, 2);
	await login();
	assert.equal(asked.length, 2, "the saved yes");
	assert.match(await login({ login: "ann" }), /no login "ann"/, "a login of another site cannot be named here");
	url = "https://other.example/";
	await login();
	assert.equal(asked.length, 3, "another site");
	url = "https://evil.example/";
	assert.match(await login(), /no login for evil\.example/);
	await login({}, "untrusted");
	assert.equal(asked.length, 3, "a run from outside cannot ask");
	vault.lock();
	url = "https://example.com/login";
	assert.match(await login(), /locked/);
	assert.ok(!JSON.stringify([asked, h.toolResults()]).includes(JSON.stringify(PASSWORD).slice(1, -1)));
});
