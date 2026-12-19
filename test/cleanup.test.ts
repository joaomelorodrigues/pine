import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { classify } from "../src/actions.ts";
import { applySetting, checkSetting } from "../src/admin.ts";
import { capCaches, deleteFromTrash, emptyAllTrash, emptyTrash, listTrash, nameIn, removeAll, removeOld, restoreFromTrash, rollLog, scanMinutes, toTrash } from "../src/cleanup.ts";
import { cleanupOf, ConfigError, loadConfig, sweepFolder, trashDir, trashMetaFile } from "../src/config.ts";
import { Notices } from "../src/notices.ts";
import { sandboxAvailable } from "../src/security.ts";
import { compact, openDb } from "../src/store.ts";
import net from "node:net";
import { harness, mockMsg, until } from "./support/harness.ts";

const DAY = 86_400_000;
const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });

/** A port nothing listens on, for a source of the test's own. */
const freePort = () =>
	new Promise<number>((resolve) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address() as net.AddressInfo;
			srv.close(() => resolve(port));
		});
	});

/** Remove a temp folder after handles in it are closed, tolerating transient Windows locks. */
function removeDir(dir: string): void {
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	} catch (e: any) {
		if (process.platform !== "win32" || (e?.code !== "EPERM" && e?.code !== "EBUSY")) throw e;
	}
}

/** A folder of the test's own, gone with the test. */
function scratch(t: { after(fn: () => void): void }, where = os.tmpdir()): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(where, "pine-cleanup-")));
	t.after(() => removeDir(dir));
	return dir;
}

/** pine's database in a folder of the test's own. It is closed before the folder goes: after-hooks run in the order they
 * were added, and Windows does not remove a folder with an open file in it. */
function scratchDb(t: { after(fn: () => void): void }): { dir: string; db: ReturnType<typeof openDb> } {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-cleanup-")));
	const db = openDb(dir);
	t.after(() => {
		try {
			db.close();
		} finally {
			removeDir(dir);
		}
	});
	return { dir, db };
}

/** Write a file and say it was last written `days` ago. */
function aged(file: string, days: number, content: string | Buffer = "x"): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
	const at = new Date(Date.now() - days * DAY);
	fs.utimesSync(file, at, at);
}

test("cleanup: the log keeps its newer half, from the start of a line", (t) => {
	const dir = scratch(t);
	const file = path.join(dir, "pine.log");
	const lines = Array.from({ length: 3000 }, (_, i) => `line ${String(i).padStart(4, "0")} ${"x".repeat(60)}`);
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	assert.equal(rollLog(file, 10), false, "under its cap it stays as it is");
	assert.equal(rollLog(file, 0.1), true);
	const kept = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
	assert.ok(fs.statSync(file).size <= 0.05 * 1024 * 1024 + 80, "half the cap is left");
	assert.match(kept[0], /^line \d{4} x+$/, "it begins with a whole line");
	assert.equal(kept.at(-1), lines.at(-1), "the newest line is the last");
	// The log is appended to by its path: the next line goes into the new file.
	fs.appendFileSync(file, "after\n");
	assert.equal(fs.readFileSync(file, "utf8").trimEnd().split("\n").at(-1), "after");
	assert.deepEqual(fs.readdirSync(dir), ["pine.log"]);
});

test("cleanup: the database gives back what deleted events held", (t) => {
	const { dir, db } = scratchDb(t);
	const add = db.prepare("INSERT INTO events (ts, topic, source, payload) VALUES (?, 't', 's', ?)");
	for (let i = 0; i < 4000; i++) add.run(1, "p".repeat(2000));
	assert.equal(compact(db), false, "nothing is free yet");
	db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	const full = fs.statSync(path.join(dir, "pine.db")).size;
	db.prepare("DELETE FROM events").run();
	assert.equal(compact(db), true);
	assert.ok(fs.statSync(path.join(dir, "pine.db")).size < full / 4, "the file is smaller");
});

test("cleanup: old files go from a folder; what is new, kept, or behind a link stays", async (t) => {
	const base = scratch(t);
	const outside = scratch(t);
	aged(path.join(outside, "victim.txt"), 30);
	const dir = path.join(base, "tmp");
	aged(path.join(dir, "old.txt"), 10);
	aged(path.join(dir, "new.txt"), 0);
	aged(path.join(dir, "deep", "er", "old.txt"), 10);
	aged(path.join(dir, "mixed", "old.txt"), 10);
	aged(path.join(dir, "mixed", "new.txt"), 0);
	aged(path.join(dir, "background", "running.log"), 10);
	// A link to a folder elsewhere: what lies there is not the folder's.
	fs.symlinkSync(outside, path.join(dir, "elsewhere"));

	assert.equal(await removeOld(base, dir, 0), 0, "0 days is never");
	assert.equal(await removeOld(base, dir, 3, [path.join(dir, "background", "running.log")]), 3);
	assert.deepEqual(fs.readdirSync(dir).sort(), ["background", "elsewhere", "mixed", "new.txt"], "an emptied folder goes too");
	assert.deepEqual(fs.readdirSync(path.join(dir, "mixed")), ["new.txt"]);
	assert.ok(fs.existsSync(path.join(dir, "background", "running.log")), "what is named to stay stays, whatever its age");
	assert.ok(fs.existsSync(path.join(outside, "victim.txt")), "nothing behind a link is touched");

	// A folder that is itself a link out of its base is not swept at all.
	fs.symlinkSync(outside, path.join(base, "out"));
	assert.equal(await removeOld(base, path.join(base, "out"), 3), 0);
	assert.ok(fs.existsSync(path.join(outside, "victim.txt")));
});

test("cleanup: caches above their cap lose the ones written longest ago, and nothing that is no cache", async (t) => {
	const home = scratch(t);
	const mb = (n: number) => Buffer.alloc(n * 1024 * 1024);
	aged(path.join(home, ".npm", "_cacache", "blob"), 20, mb(2));
	aged(path.join(home, ".cache", "pip", "wheel"), 10, mb(1));
	aged(path.join(home, ".cache", "browser", "build"), 1, mb(1));
	aged(path.join(home, "notes.txt"), 40, mb(1));
	aged(path.join(home, "tmp", "big"), 40, mb(1));

	assert.equal(await capCaches(home, 0), 0, "0 is no limit");
	assert.equal(await capCaches(home, 8), 0, "under the cap nothing goes");
	assert.equal(await capCaches(home, 2), 2 * 1024 * 1024, "the oldest went, and then it fits");
	assert.ok(!fs.existsSync(path.join(home, ".npm")));
	assert.ok(fs.existsSync(path.join(home, ".cache", "pip", "wheel")) && fs.existsSync(path.join(home, ".cache", "browser", "build")));
	assert.equal(await capCaches(home, 1), 1024 * 1024);
	assert.deepEqual(fs.readdirSync(path.join(home, ".cache")), ["browser"], "the one written last is the one that stays");
	assert.ok(fs.existsSync(path.join(home, "notes.txt")) && fs.existsSync(path.join(home, "tmp", "big")), "only caches are capped");
});

test("cleanup: tidied files wait in pine's trash (~/.pine/trash/<agent>/...), with collision numbering, restore, and expiry", async (t) => {
	const ws = scratch(t);
	const trashRoot = scratch(t);
	const meta = path.join(scratch(t), "trash.json");
	const outside = scratch(t);
	aged(path.join(ws, "audio", "a.mp3"), 5);
	aged(path.join(ws, "audio", "b.mp3"), 5);
	aged(path.join(ws, "report.pdf"), 5);
	aged(path.join(outside, "victim.txt"), 5);
	fs.symlinkSync(path.join(outside, "victim.txt"), path.join(ws, "pointer"));

	for (const bad of ["nothing.txt", "../x", ""]) assert.throws(() => nameIn(ws, bad), Error, `"${bad}" is no name in the workspace`);
	const at = Date.now() - 3 * DAY;
	const moved = await toTrash(trashRoot, "voice", ws, [nameIn(ws, "audio/a.mp3"), nameIn(ws, "report.pdf"), nameIn(ws, "pointer")], { now: at, metaFile: meta });
	assert.deepEqual(moved.sort(), ["audio/a.mp3", "pointer", "report.pdf"]);
	assert.deepEqual(fs.readdirSync(ws).sort(), ["audio"], "workspace stays clean with no hidden .trash folder");
	assert.ok(fs.existsSync(path.join(trashRoot, "voice", "audio", "a.mp3")) && fs.existsSync(path.join(trashRoot, "voice", "report.pdf")), "each lies under trash/<agent>/<rel>");
	assert.ok(!fs.existsSync(path.join(trashRoot, ".meta.json")), "metadata lives outside trashRoot when metaFile is passed");
	assert.ok(fs.lstatSync(path.join(trashRoot, "voice", "pointer")).isSymbolicLink() && fs.existsSync(path.join(outside, "victim.txt")), "a link is moved itself, not what it points at");

	// Collision numbering: trashing another report.pdf becomes "report 2.pdf" with original "report.pdf".
	aged(path.join(ws, "report.pdf"), 5, "second");
	const dup = await toTrash(trashRoot, "voice", ws, [nameIn(ws, "report.pdf")], { now: Date.now(), metaFile: meta });
	assert.deepEqual(dup, ["report 2.pdf"]);
	assert.equal(fs.readFileSync(path.join(trashRoot, "voice", "report 2.pdf"), "utf8"), "second");

	// Put back restores to original path, and refuses to overwrite an existing file.
	const restored = await restoreFromTrash(trashRoot, "voice", "report 2.pdf", ws, meta);
	assert.deepEqual(restored, { restored: "report.pdf" });
	assert.equal(fs.readFileSync(path.join(ws, "report.pdf"), "utf8"), "second");
	await assert.rejects(restoreFromTrash(trashRoot, "voice", "report.pdf", ws, meta), /already exists/);

	assert.equal(await emptyTrash(trashRoot, "voice", 7, meta), 0, "three days are not seven");
	assert.equal(await emptyTrash(trashRoot, "voice", 2, meta), 3);
	assert.ok(!fs.existsSync(path.join(trashRoot, "voice")), "empty agent trash folder is cleaned up");
	assert.ok(fs.existsSync(path.join(outside, "victim.txt")));

	// A trash folder that is a symlink somewhere else takes nothing.
	fs.symlinkSync(outside, path.join(trashRoot, "voice"));
	await assert.rejects(toTrash(trashRoot, "voice", ws, [nameIn(ws, "audio/b.mp3")], { metaFile: meta }));
	assert.ok(fs.existsSync(path.join(ws, "audio", "b.mp3")));
	assert.deepEqual(fs.readdirSync(outside), ["victim.txt"]);
});

test("cleanup: pine.json and an agent's own file say what goes; the old names are still read, and what is no number is refused", async (t) => {
	const h = await harness({ pine: { limits: { conversationDays: 3, eventRetentionDays: 9 }, cleanup: { cacheMb: 50 } }, agents: { main: {}, voice: { agent: { cleanup: { conversationDays: 1, tidy: "ask", idleDays: 30, folders: { "audio/": 2 } } } } } } as any);
	t.after(() => h.close());
	const cfg = h.pine.cfg;
	assert.deepEqual([cfg.cleanup.conversationDays, cfg.cleanup.eventDays, cfg.cleanup.cacheMb, cfg.cleanup.runDays, cfg.cleanup.worktreeDays], [3, 9, 50, 7, 7]);
	assert.deepEqual([cfg.cleanup.reviewDays, cfg.cleanup.tidy, cfg.cleanup.idleDays, cfg.cleanup.receivedDays], [7, "auto", 14, 7]);
	assert.deepEqual(cleanupOf(cfg, cfg.agents.main), { conversationDays: 3, archiveDays: 7, ephemeralDays: 1, runDays: 7, scratchDays: 7, cacheMb: 50, trashDays: 7, idleDays: 14, receivedDays: 7, designDays: 30, tidy: "auto", folders: {}, protect: [] });
	assert.deepEqual(cleanupOf(cfg, cfg.agents.voice), { conversationDays: 1, archiveDays: 7, ephemeralDays: 1, runDays: 7, scratchDays: 7, cacheMb: 50, trashDays: 7, idleDays: 30, receivedDays: 7, designDays: 30, tidy: "ask", folders: { audio: 2 }, protect: [] });
	assert.deepEqual([sweepFolder("out/sound"), sweepFolder("../x"), sweepFolder("/etc"), sweepFolder("."), sweepFolder("")], ["out/sound", undefined, undefined, undefined, undefined]);

	const file = path.join(h.home, "pine.json");
	const raw = JSON.parse(fs.readFileSync(file, "utf8"));
	fs.writeFileSync(file, JSON.stringify({ ...raw, cleanup: { cacheMb: "lots", sweep: 1, logMb: 0, tidy: "sometimes" } }));
	// Each wrong key is named (the names are the test's own).
	assert.throws(() => loadConfig(h.home), (e: unknown) => e instanceof ConfigError && ["cleanup.tidy", "cleanup.cacheMb", "cleanup.sweep", "cleanup.logMb"].every((k) => e.message.includes(k)));
	fs.writeFileSync(file, JSON.stringify(raw));
	const agentFile = path.join(h.home, "agents", "voice", "agent.json");
	fs.writeFileSync(agentFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(agentFile, "utf8")), cleanup: { eventDays: 3, folders: { "../outside": 1, ok: 0 } } }));
	assert.throws(() => loadConfig(h.home), (e: unknown) => e instanceof ConfigError && ["cleanup.eventDays", "../outside", '"ok"'].every((k) => e.message.includes(k)));
});

test("cleanup: the owner sets it for all agents and for one; an agent's own number decides when its conversations go", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: { files: { "skills/x/SKILL.md": "---\nname: x\ndescription: d\n---\nx" }, agent: { skills: ["workspace/skills"] } } } } as any);
	t.after(() => h.close());
	const cfg = h.pine.cfg;
	const m = h.pine.agents;

	applySetting(cfg, checkSetting(cfg, "cleanup.cacheMb", "200", []));
	assert.equal(cfg.cleanup.cacheMb, 200);
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).cleanup.cacheMb, 200);
	assert.throws(() => checkSetting(cfg, "cleanup.eventDays", "0", []));
	applySetting(cfg, checkSetting(cfg, "cleanup.cacheMb", "default", []));
	assert.equal(cfg.cleanup.cacheMb, 1024);

	const done = await m.updateAgent("voice", { cleanup: { conversationDays: 2, trashDays: "0", folders: { audio: 1 } } });
	assert.ok(done.warnings.some((w) => w.includes("audio")), "the owner is warned that what goes from audio is gone for good");
	assert.deepEqual(cfg.agents.voice.cleanup, { conversationDays: 2, trashDays: 0, folders: { audio: 1 }, protect: [] });
	for (const cleanup of [{ folders: { "..": 1 } }, { folders: { skills: 1 } }, { eventDays: 1 }, { cacheMb: -1 }]) await assert.rejects(m.updateAgent("voice", { cleanup }), Error, JSON.stringify(cleanup));
	assert.deepEqual(cfg.agents.voice.cleanup, { conversationDays: 2, trashDays: 0, folders: { audio: 1 }, protect: [] }, "what was refused changed nothing");

	// Three days without a word: gone for the agent that keeps two, kept by the one that keeps seven.
	for (const agent of ["main", "voice"]) await m.run({ agent, session: "old", prompt: "x", ...owner });
	(h.pine.tasks as any).db.prepare("UPDATE tasks SET created = ?").run(Date.now() - 3 * DAY);
	assert.deepEqual([typeof m.conversations("voice").find((c) => c.session === "old")!.expires, m.conversations("voice").find((c) => c.session === "old")!.expires! < Date.now(), m.conversations("main").find((c) => c.session === "old")!.expires! > Date.now()], ["number", true, true]);
	assert.equal((await m.tidy()).conversations, 1);
	assert.deepEqual([m.conversations("voice").some((c) => c.session === "old"), m.conversations("main").some((c) => c.session === "old")], [false, true]);

	await m.updateAgent("voice", { cleanup: { conversationDays: "default", trashDays: "default", folders: {} } });
	assert.deepEqual(cfg.agents.voice.cleanup, { folders: {}, protect: [] });
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "voice", "agent.json"), "utf8")).cleanup, undefined, "nothing of its own is left in its file");
});

test("cleanup: what a sub-agent did step by step goes with its task, or when its time is up", async (t) => {
	const h = await harness({ pine: { cleanup: { runDays: 5 } }, agents: { main: {} } } as any);
	t.after(() => h.close());
	const m = h.pine.agents;
	const runs = path.join(h.home, "agents", "main", "sessions", "_tasks");
	await m.tidy();
	// Two one-off runs, and a conversation that started a third.
	const a = await m.run({ agent: "main", session: "new", prompt: "one", ...owner });
	const b = await m.run({ agent: "main", session: "new", prompt: "two", ...owner });
	const talk = await m.run({ agent: "main", session: "talk", prompt: "x", ...owner });
	const c = await m.run({ agent: "main", session: "new", prompt: "three", parent: h.pine.tasks.get(talk.id), ...owner } as any);
	fs.mkdirSync(path.join(runs, "999999"));
	assert.deepEqual(fs.readdirSync(runs).sort(), [String(a.id), String(b.id), String(c.id), "999999"].sort());

	// What a taken-back message's tasks did waits with them for a redo.
	fs.mkdirSync(path.join(runs, "888888"));
	(h.pine as any).agents.kv.set("undone:main:talk", [{ task: 888887, rows: [{ id: 888888 }], marks: {} }]);
	assert.equal(m.tidyRuns(h.pine.cfg.agents.main), 1, "a folder no task has goes");
	assert.ok(fs.existsSync(path.join(runs, "888888")));
	(h.pine as any).agents.kv.set("undone:main:talk", null);
	assert.equal(m.tidyRuns(h.pine.cfg.agents.main), 1, "the redo is off: it goes too");
	(h.pine.tasks as any).db.prepare("UPDATE tasks SET finished = ? WHERE id = ?").run(Date.now() - 6 * DAY, a.id);
	assert.equal(m.tidyRuns(h.pine.cfg.agents.main), 1, "six days are more than five");
	assert.deepEqual(fs.readdirSync(runs).sort(), [String(b.id), String(c.id)].sort());
	assert.ok(h.pine.tasks.get(a.id), "its answer stays in the list");

	// Removed with the conversation that started it.
	await m.removeSession("main", "talk");
	assert.deepEqual(fs.readdirSync(runs), [String(b.id)]);

	h.pine.cfg.cleanup.runDays = 0;
	(h.pine.tasks as any).db.prepare("UPDATE tasks SET finished = ? WHERE id = ?").run(Date.now() - 600 * DAY, b.id);
	assert.equal(m.tidyRuns(h.pine.cfg.agents.main), 0, "0 keeps them as long as their task");
});

test("cleanup: an agent's temp files, the workspace folders named for it and its trash go by its settings, and nothing else in its workspace", async (t) => {
	const h = await harness({ agents: { main: {}, voice: { agent: { cleanup: { scratchDays: 2, trashDays: 1, folders: { audio: 3 } } }, files: { "MEMORY.md": "the intro is audio/intro.mp3", "audio/intro.mp3": "new" } } } } as any);
	t.after(() => h.close());
	const ws = h.workspace("voice");
	const tmp = path.join(h.home, "sandbox", "voice", "tmp");
	// (The tidying of the start is over before anything old is put there.)
	await h.pine.agents.tidy();
	aged(path.join(tmp, "old.wav"), 5);
	aged(path.join(tmp, "fresh.wav"), 0);
	aged(path.join(ws, "audio", "said-last-week.mp3"), 8);
	aged(path.join(ws, "old-report.pdf"), 400);
	const tBase = trashDir(h.home);
	const tMeta = trashMetaFile(h.pine.cfg);
	aged(path.join(ws, "gone.txt"), 2);
	await toTrash(tBase, "voice", ws, [nameIn(ws, "gone.txt")], { now: Date.now() - 2 * DAY, metaFile: tMeta });
	aged(path.join(ws, "just-now.txt"), 0);
	await toTrash(tBase, "voice", ws, [nameIn(ws, "just-now.txt")], { now: Date.now(), metaFile: tMeta });

	assert.deepEqual(await h.pine.agents.tidyAgent(h.pine.cfg.agents.voice), { scratch: 1, caches: 0, folders: 1, trash: 1, designs: 0 });
	assert.deepEqual(fs.readdirSync(tmp), ["fresh.wav"]);
	assert.deepEqual(fs.readdirSync(path.join(ws, "audio")), ["intro.mp3"]);
	assert.ok(fs.existsSync(path.join(ws, "old-report.pdf")), "what lies in the workspace outside the named folders is the agent's to keep, however old");
	assert.deepEqual(fs.readdirSync(trashDir(h.home, "voice")), ["just-now.txt"]);
	// The other agent has none of these settings: its files stay.
	aged(path.join(h.workspace("main"), "audio", "old.mp3"), 50);
	assert.deepEqual(await h.pine.agents.tidyAgent(h.pine.cfg.agents.main), { scratch: 0, caches: 0, folders: 0, trash: 0, designs: 0 });
	assert.ok(fs.existsSync(path.join(h.workspace("main"), "audio", "old.mp3")));

	const st = await h.pine.agents.storage();
	const voice = st.agents.find((x) => x.id === "voice")!;
	assert.deepEqual([voice.own.sort(), voice.cleanup.folders, voice.scratch > 0, voice.trash > 0, voice.workspace > 0], [["folders", "scratchDays", "trashDays"], { audio: 3 }, true, true, true]);
	assert.equal(st.total, Object.values(st.pine).reduce((x, y) => x + y, 0) + st.agents.reduce((n, x) => n + x.conversations + x.runs + x.workspace + x.designs + x.trash + x.scratch + x.caches + x.home, 0));
	assert.equal(await h.pine.agents.clearStorage("voice", "scratch") > 0, true);
	assert.deepEqual(fs.readdirSync(tmp), []);
});

test("cleanup: where the owner is asked, the main agent looks at a workspace by name and takes away only what is there and not the agent's own, after the owner's yes", async (t) => {
	const h = await harness({
		pine: { main: "main" },
		agents: {
			main: {},
			voice: { files: { "MEMORY.md": "The jingle is jingle.mp3. Keep it.", "jingle.mp3": "j", "said/one.mp3": "1", "said/two.mp3": "22", "report.pdf": "pdf", "skills/x/SKILL.md": "---\nname: x\ndescription: d\n---\nx" }, agent: { skills: ["workspace/skills"], cleanup: { tidy: "ask" } } },
		},
	} as any);
	t.after(() => h.close());
	const asked: any[] = [];
	let yes = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, yes, "test");
	});
	const as = (agent: string, session: string) => async (...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	const main = as("main", "tidy");
	const ws = h.workspace("voice");
	// The agent read one of them in a conversation that is kept, and spoke of "said" as a word, not as a folder.
	await h.pine.agents.run({ agent: "voice", session: "talk", prompt: mockMsg([{ tools: [call("read", { path: "report.pdf" })] }, { text: "As I said, the old-jingle.mp3 is gone." }]), ...owner });

	const entry = async (name: string, folder = "") => (await h.pine.agents.workspaceFiles("voice", folder)).entries.find((e) => e.path === name);
	assert.ok((await entry("MEMORY.md"))?.own, "one of the agent's own files");
	assert.ok((await entry("skills/"))?.own, "a skill folder of the agent's");
	assert.deepEqual((await entry("jingle.mp3"))?.noted, ["MEMORY.md"], "named by its memory: old-jingle.mp3 is another name");
	assert.deepEqual([(await entry("report.pdf"))?.used, (await entry("jingle.mp3"))?.used], [1, 0], "used in a conversation that is kept");
	assert.deepEqual([(await entry("said/"))?.files, (await entry("said/"))?.bytes, (await entry("said/"))?.noted, (await entry("said/"))?.used], [2, 3, [], 0], "said is a word there, not the folder");
	assert.equal((await entry("said/two.mp3", "said"))?.bytes, 2);
	// The main agent looks through its tool without asking anybody, and owner chats stay untainted.
	await main(call("workspace_files", { agent: "voice" }));
	assert.equal(h.pine.agents.conversations("main").find((c) => c.session === "tidy")!.outside, undefined);
	assert.equal(asked.length, 0, "looking asks nobody");

	// A name that is not there (a list written from memory), the agent's own file, its skills, a way out: refused before anybody is asked.
	for (const remove of [["said/one.mp3", "said/three.mp3"], ["MEMORY.md"], ["skills/x/SKILL.md"], ["../main"]]) await main(call("clean_workspace", { agent: "voice", remove }));
	assert.equal(asked.length, 0);
	assert.deepEqual(fs.readdirSync(path.join(ws, "said")).sort(), ["one.mp3", "two.mp3"]);
	assert.ok(fs.existsSync(path.join(ws, "MEMORY.md")) && fs.existsSync(path.join(ws, "skills", "x", "SKILL.md")));

	// The owner says no: nothing moves. The question names what goes and the reason given.
	yes = false;
	await main(call("clean_workspace", { agent: "voice", remove: ["said"], why: "old recordings voice says it does not need" }));
	assert.equal(asked.length, 1);
	assert.ok(asked[0].summary.includes("said/") && asked[0].why.includes("old recordings voice says it does not need"));
	assert.equal(asked[0].tainted, false);
	assert.ok(fs.existsSync(path.join(ws, "said", "one.mp3")));

	// Yes: into pine's trash (~/.pine/trash/voice/...), where they lay.
	yes = true;
	await main(call("clean_workspace", { agent: "voice", remove: ["said/", "said/one.mp3", "report.pdf"] }));
	assert.equal(asked.length, 2);
	const voiceTrash = trashDir(h.home, "voice");
	assert.deepEqual(fs.readdirSync(voiceTrash).sort(), ["report.pdf", "said"]);
	assert.deepEqual(fs.readdirSync(ws).sort(), ["MEMORY.md", "jingle.mp3", "skills"].sort());
	const listed = await h.pine.agents.workspaceFiles("voice");
	assert.equal(listed.trash.files, 3, "pine's trash is counted for the agent");

	// An agent whose trash keeps nothing: deleted at once, still after the owner's yes.
	await h.pine.agents.updateAgent("voice", { cleanup: { trashDays: 0 } });
	await main(call("clean_workspace", { agent: "voice", remove: ["jingle.mp3"] }));
	assert.equal(asked.length, 3);
	assert.ok(!fs.existsSync(path.join(ws, "jingle.mp3")) && !fs.existsSync(path.join(voiceTrash, "jingle.mp3")));

	// What takes how much, and what goes by itself for whom.
	const voice = (await h.pine.agents.storage()).agents.find((x) => x.id === "voice")!;
	assert.deepEqual([voice.cleanup.tidy, voice.cleanup.trashDays, voice.own.sort(), voice.workspace > 0, voice.trash > 0], ["ask", 0, ["tidy", "trashDays"], true, true]);

	// These are the main agent's alone.
	await h.pine.agents.run({ agent: "voice", prompt: "only voice says this", ...owner });
	const offered = JSON.stringify(h.mock.state.requests.filter((r: any) => JSON.stringify(r.body.messages ?? []).includes("only voice says this")).at(-1).body.tools ?? []);
	assert.ok(!offered.includes("clean_workspace") && !offered.includes("workspace_files"));
});

test("cleanup: with automatic tidying nobody is asked, and only what the agent itself released and nothing has used since goes", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: { files: { "mine.txt": "m" } }, voice: { files: { "MEMORY.md": "The price list is noted.pdf. The intro is old/intro.mp3.", "AGENTS.md": "# Voice\n\nSpeaks. Put every sound you make into old/." } } } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const as = (agent: string, session: string) => async (...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	const main = as("main", "tidy");
	const voice = as("voice", "work");
	const ws = h.workspace("voice");
	const there = (name: string) => fs.existsSync(path.join(ws, name));
	const said = async (agent = "voice") => {
		const { entries } = await h.pine.agents.workspaceFiles(agent);
		return { released: entries.filter((e) => e.released).map((e) => e.path).sort(), kept: entries.filter((e) => e.keeps).map((e) => e.path).sort() };
	};
	await h.pine.agents.tidy();
	for (const name of ["old/a.mp3", "old/b.mp3", "old/intro.mp3", "noted.pdf", "keep.csv", "unreleased.txt", "late.txt", "seen.txt", "stale.log", "notes.txt", "used.txt"]) aged(path.join(ws, name), 30);
	aged(path.join(ws, "fresh.mp3"), 0);
	aged(path.join(ws, "old", "today.mp3"), 0);
	// In a conversation that is kept, the agent uses one of them; a little later it says, in another run, that it can go.
	await voice(call("read", { path: "used.txt" }));

	// The agent says it itself, of files that are there; what it keeps and its own files never go, and saying so deletes nothing.
	await as("voice", "later")(call("release_files", { remove: ["old/", "fresh.mp3", "noted.pdf", "late.txt", "seen.txt", "used.txt", "nothing.txt", "MEMORY.md", "keep.csv"], keep: ["keep.csv"] }));
	assert.deepEqual(await said(), { released: ["fresh.mp3", "late.txt", "noted.pdf", "old/", "seen.txt", "used.txt"], kept: ["keep.csv"] });
	assert.ok(there("old/a.mp3"));
	// One it released is written again, another is read again.
	fs.writeFileSync(path.join(ws, "late.txt"), "changed");
	fs.utimesSync(path.join(ws, "seen.txt"), new Date(Date.now() + 3_600_000), new Date(Date.now() - 30 * DAY));

	await main(call("clean_workspace", { agent: "voice", remove: ["old", "fresh.mp3", "noted.pdf", "late.txt", "seen.txt", "used.txt", "unreleased.txt"] }));
	assert.equal(asked.length, 0, "nobody is asked");
	// A released folder is its old files: the one written today stays in it, and so does the one its memory names,
	// although its instructions name the folder as the place for every sound it makes.
	assert.deepEqual(fs.readdirSync(path.join(trashDir(h.home, "voice"), "old")).sort(), ["a.mp3", "b.mp3"]);
	assert.deepEqual(fs.readdirSync(path.join(ws, "old")).sort(), ["intro.mp3", "today.mp3"]);
	// What stays: used shortly before the run that released it (a use, not the review), new, named by its memory,
	// changed or used after its release, never released, and what it keeps.
	for (const name of ["used.txt", "fresh.mp3", "noted.pdf", "late.txt", "seen.txt", "unreleased.txt", "keep.csv"]) assert.ok(there(name), `${name} stays`);
	await main(call("clean_workspace", { agent: "voice", remove: ["keep.csv"] }));
	assert.ok(there("keep.csv"), "what it relies on stays whatever is asked");

	// pine asks the agent itself, with the names of its own files that could go and nothing of the main agent's
	// conversation, so nobody is asked although that conversation has read outside content by now. The run hangs under
	// the conversation that asked.
	await main(call("workspace_files", { agent: "voice", ask: true }));
	assert.equal(asked.length, 0);
	const told = h.pine.tasks.list({ agent: "voice", limit: 50 }).find((x: any) => x.parent !== undefined)!;
	assert.ok(told.prompt.includes("stale.log") && !told.prompt.includes("MEMORY.md"), "it is shown its own files that could go, and not its own instructions");
	assert.equal(h.pine.tasks.get(told.parent!)!.session, "tidy");
	await as("voice", "review")(call("release_files", { remove: ["stale.log", "ghost.log"], keep: ["notes.txt"] }));
	assert.deepEqual(await said(), { released: ["fresh.mp3", "late.txt", "noted.pdf", "old/", "seen.txt", "stale.log", "used.txt"], kept: ["keep.csv", "notes.txt"] });
	await main(call("clean_workspace", { agent: "voice", remove: ["stale.log"] }));
	assert.deepEqual([there("stale.log"), asked.length], [false, 0]);

	// What it released in a conversation that had read outside content does not go without the owner.
	await main(call("release_files", { remove: ["mine.txt"] }));
	await main(call("clean_workspace", { remove: ["mine.txt"] }));
	assert.deepEqual([fs.existsSync(path.join(h.workspace("main"), "mine.txt")), asked.length], [true, 0]);
	// With the owner there, the whole list can be put to them all the same.
	await main(call("clean_workspace", { agent: "voice", remove: ["unreleased.txt"], ask: true }));
	assert.deepEqual([there("unreleased.txt"), asked.length], [false, 1]);

	// Switched off for an agent: nothing is taken out of its workspace, asked or not.
	await h.pine.agents.updateAgent("voice", { cleanup: { tidy: "off" } });
	await main(call("clean_workspace", { agent: "voice", remove: ["fresh.mp3"], ask: true }));
	assert.deepEqual([there("fresh.mp3"), asked.length], [true, 1]);

	// A renamed agent takes what it said along, and a removed one leaves nothing of it.
	await h.pine.agents.updateAgent("voice", { cleanup: { tidy: "default" } });
	await h.pine.agents.renameAgent("voice", "speaker");
	assert.deepEqual((await said("speaker")).kept, ["keep.csv", "notes.txt"]);
	const kv = (h.pine as any).agents.kv;
	assert.equal(Boolean(kv.get("verdict:voice")), false);
	await h.pine.agents.removeAgent("speaker");
	assert.equal(Boolean(kv.get("verdict:speaker")), false);
});

test("cleanup: a file goes only when each conversation that used it said it can go, asked in a copy of itself that leaves the conversation as it was", async (t) => {
	// What each conversation answers when pine asks a copy of it: the copy is told apart by the conversation's first message.
	const answers: Record<string, any[]> = {
		"in-the-show": [{ tools: [call("release_files", { keep: ["intro.mp3"] })] }, { text: "intro stays" }],
		"in-the-draft": [{ tools: [call("release_files", { remove: ["take.mp3", "only.mp3"] })] }, { text: "both can go" }],
	};
	const pick = ({ before }: { before: unknown[] }) => Object.entries(answers).find(([mark]) => JSON.stringify(before).includes(mark))?.[1];
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {} }, mockOptions: { pick } } as any);
	t.after(() => h.close());
	const ws = h.workspace("voice");
	const voice = (session: string, tools: any[], mark = "") => h.pine.agents.run({ agent: "voice", session, prompt: mockMsg([{ tools }], mark), ...owner });
	await h.pine.agents.tidy();
	for (const name of ["intro.mp3", "take.mp3", "loose.mp3", "only.mp3"]) aged(path.join(ws, name), 30);
	// Two owner conversations use files (owner conversations never taint).
	await voice("show", [call("read", { path: "intro.mp3" })], "in-the-show ");
	await voice("draft", [call("read", { path: "take.mp3" }), call("read", { path: "only.mp3" })], "in-the-draft ");
	const plan = async (names: string[]) => {
		const p = await h.pine.agents.planClean("voice", names, { idleDays: 0 });
		return { go: p.targets.map((x) => x.path).sort(), stay: p.left.map((x) => x.path).sort() };
	};
	const waits = async () => Object.fromEntries((await h.pine.agents.workspaceFiles("voice")).entries.filter((e) => e.waits).map((e) => [e.path, e.waits]));

	// The agent releases them in a conversation of its own: what another conversation used stays for it.
	await voice("tidy", [call("release_files", { remove: ["intro.mp3", "take.mp3", "loose.mp3"] })]);
	assert.deepEqual(await waits(), { "intro.mp3": ["show"], "take.mp3": ["draft"], "only.mp3": ["draft"] });
	assert.deepEqual(await plan(["intro.mp3", "take.mp3", "loose.mp3"]), { go: ["loose.mp3"], stay: ["intro.mp3", "take.mp3"] });

	// The main agent has the conversations asked, each about what it used, in a copy of itself.
	const history = (session: string) => {
		const dir = path.join(h.pine.cfg.agents.voice.dir, "sessions", session);
		return fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
	};
	const before = { list: h.pine.agents.conversations("voice").map((c) => [c.session, c.tasks]).sort(), show: history("show"), draft: history("draft") };
	await h.pine.agents.run({ agent: "main", session: "tidy", prompt: mockMsg([{ tools: [call("workspace_files", { agent: "voice", ask: true })] }]), ...owner });
	assert.deepEqual({ list: h.pine.agents.conversations("voice").map((c) => [c.session, c.tasks]).sort(), show: history("show"), draft: history("draft") }, before, "no conversation was added to, and no copy is left");
	assert.deepEqual(await waits(), {});
	const keeps = (await h.pine.agents.workspaceFiles("voice")).entries.filter((e) => e.keeps).map((e) => e.path);
	assert.deepEqual(keeps, ["intro.mp3"]);
	// Both take.mp3 and only.mp3 were released by the clean owner conversation copy.
	assert.deepEqual(await plan(["take.mp3", "loose.mp3", "only.mp3"]), { go: ["loose.mp3", "only.mp3", "take.mp3"], stay: [] });
	await assert.rejects(h.pine.agents.planClean("voice", ["intro.mp3"], { idleDays: 0 }), Error);

	// A conversation that uses a file again after it said it can go holds it again.
	await voice("draft", [call("read", { path: "take.mp3" })], "in-the-draft ");
	assert.deepEqual(await waits(), { "take.mp3": ["draft"] });
	assert.deepEqual(await plan(["take.mp3"]), { go: [], stay: ["take.mp3"] });
});

test("cleanup: in the tidying pine starts by itself nothing waits for an answer: what would ask is refused at once", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {}, asks: { agent: { cleanup: { tidy: "ask" } } } } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => void asked.push(e.payload));
	for (const agent of ["voice", "asks"]) aged(path.join(h.workspace(agent), "old.wav"), 40);
	await h.pine.agents.releaseFiles("voice", { remove: ["old.wav"] });
	await h.pine.agents.releaseFiles("asks", { remove: ["old.wav"] });
	const unattended = async (name: string, steps: any[]) => {
		h.mock.state.scripts[name] = [...steps, { text: "done" }];
		const task = h.pine.agents.submit({ agent: "main", session: "new", kind: "notify", trust: "owner", prompt: `[from pine] @@REF:${name}@@`, unattended: true } as any);
		await until(() => ["done", "failed"].includes(h.pine.tasks.get(task.id)!.status), 8000, "the run to end");
		assert.equal(h.pine.tasks.get(task.id)!.meta.unattended, true);
	};
	const left = () => [fs.existsSync(path.join(h.workspace("voice"), "old.wav")), fs.existsSync(path.join(h.workspace("asks"), "old.wav"))];
	// The run pine starts, scripted: it asks for the owner's yes, and tries an agent whose tidying asks the owner.
	await unattended("asking", [{ tools: [call("clean_workspace", { agent: "voice", remove: ["old.wav"], ask: true })] }, { tools: [call("clean_workspace", { agent: "asks", remove: ["old.wav"] })] }]);
	assert.deepEqual([left(), asked], [[true, true], []], "no question waits for an answer that will not come, and nothing went");
	// What asks nobody goes.
	await unattended("auto", [{ tools: [call("clean_workspace", { agent: "voice", remove: ["old.wav"] })] }]);
	assert.deepEqual([left(), asked], [[false, true], []]);
});

test("cleanup: pine starts the tidying of the workspaces itself when its days are up, also when it was off meanwhile, and not for nothing", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {}, asks: { agent: { cleanup: { tidy: "ask" } } } } } as any);
	t.after(() => h.close());
	const kv = (h.pine as any).agents.kv;
	const due = () => (h.pine.schedules as any).choresDue();
	// The runs pine starts by itself for the main agent; the harness starts no other.
	const started = () => h.pine.tasks.list({ agent: "main", limit: 50 }).filter((x: any) => x.meta?.unattended);
	// Seen for the first time, it counts from then: nothing is started at a first start.
	assert.ok(Date.now() - kv.get("chore:review") < 60_000);
	assert.equal(started().length, 0);
	for (const agent of ["voice", "asks"]) aged(path.join(h.workspace(agent), "old.wav"), 40);

	// Six days: not yet (the time it last ran stays as it was). Eight days, as after a week in which pine was off: now, once.
	const sixDays = Date.now() - 6 * DAY;
	kv.set("chore:review", sixDays);
	due();
	assert.equal(kv.get("chore:review"), sixDays);
	kv.set("chore:review", Date.now() - 8 * DAY);
	due();
	await until(() => started().length === 1, 5000, "the main agent to be told to tidy");
	due();
	assert.equal(started().length, 1, "not again before its days are up");
	const told = started()[0];
	assert.deepEqual((await h.pine.agents.reviewDue(false)).due, ["voice"], "only an agent whose tidying asks nobody, and that has something old");
	assert.ok(told.prompt.includes("voice"));
	assert.equal(told.meta.trust, "owner");

	// Nothing old anywhere: no run. And switched off: never by itself.
	fs.rmSync(path.join(h.workspace("voice"), "old.wav"));
	assert.equal(await h.pine.agents.startReview(), undefined);
	aged(path.join(h.workspace("voice"), "old.wav"), 40);
	h.pine.cfg.cleanup.reviewDays = 0;
	const longAgo = Date.now() - 80 * DAY;
	kv.set("chore:review", longAgo);
	due();
	assert.deepEqual([kv.get("chore:review"), started().length], [longAgo, 1]);
});

test("cleanup: a file a source received is kept as long as the cleanup settings say, for the agent the source belongs to", async (t) => {
	const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
	const drop = (port: number, more: Record<string, unknown> = {}) => ({ type: "smtp", host: "127.0.0.1", port, allow: ["127.0.0.1"], start: "always", ...more });
	const h = await harness({
		pine: { sources: { scans: drop(p1) }, cleanup: { receivedDays: 10 } },
		agents: { main: {}, voice: { agent: { cleanup: { receivedDays: 2 }, sources: { mine: drop(p2), long: drop(p3, { keepDays: 30 }) } } } },
	} as any);
	t.after(() => h.close());
	const files = (key: string) => path.join(h.home, "data", "sources", key, "files");
	for (const key of ["scans", "mine@voice", "long@voice"]) for (const days of [1, 5, 20]) aged(path.join(files(key), `${days}.pdf`), days);
	// Old files go when a source starts, and every few hours after.
	await h.restart();
	await until(() => !fs.existsSync(path.join(files("mine@voice"), "5.pdf")), 5000, "the sources to start");
	assert.deepEqual(fs.readdirSync(files("scans")).sort(), ["1.pdf", "5.pdf"], "for all agents: pine's setting, ten days");
	assert.deepEqual(fs.readdirSync(files("mine@voice")).sort(), ["1.pdf"], "an agent's own source: that agent's two days");
	assert.deepEqual(fs.readdirSync(files("long@voice")).sort(), ["1.pdf", "20.pdf", "5.pdf"], "a source that says its own days keeps to them");
});

test("cleanup: an agent sets its own cleanup; keeping longer holds at once, deleting sooner is put to the owner, and what it protects nothing removes", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: { files: { "projects/plan.md": "p", "audio/keep/intro.mp3": "i", "audio/old.mp3": "o", "MEMORY.md": "m" } } } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	let yes = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, yes, "test");
	});
	const as = (agent: string, session: string) => async (...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	const voice = as("voice", "work");
	const cfg = h.pine.cfg;
	const ws = h.workspace("voice");
	await h.pine.agents.tidy();

	// Keeping longer and protecting: at once, nobody asked.
	await voice(call("cleanup", { conversationDays: 30, cacheMb: 0, protect: ["projects", "audio/keep"] }));
	assert.equal(asked.length, 0, "keeping longer and protecting ask nobody");
	assert.deepEqual([cfg.agents.voice.cleanup.conversationDays, cfg.agents.voice.cleanup.cacheMb, cfg.agents.voice.cleanup.protect], [30, 0, ["projects", "audio/keep"]]);

	// Deleting sooner is put to the owner: fewer days, a folder emptied by age, protecting no longer.
	await voice(call("cleanup", { sweep: "audio: 2", conversationDays: 3 }));
	assert.equal(asked.length, 1);
	assert.deepEqual([cfg.agents.voice.cleanup.conversationDays, cfg.agents.voice.cleanup.folders], [3, { audio: 2 }]);
	yes = false;
	await voice(call("cleanup", { unprotect: ["projects"] }));
	assert.equal(asked.length, 2);
	assert.deepEqual(cfg.agents.voice.cleanup.protect, ["projects", "audio/keep"], "the owner said no");
	yes = true;
	// A folder cannot be emptied by age and protected at once.
	await voice(call("cleanup", { protect: ["audio"] }));
	assert.deepEqual([cfg.agents.voice.cleanup.protect, asked.length], [["projects", "audio/keep"], 2]);

	// What is protected survives the sweep by age, the review and the agent's own release.
	aged(path.join(ws, "audio", "old.mp3"), 10);
	aged(path.join(ws, "audio", "keep", "intro.mp3"), 10);
	aged(path.join(ws, "projects", "plan.md"), 40);
	assert.equal((await h.pine.agents.tidyAgent(cfg.agents.voice)).folders, 1);
	assert.ok(!fs.existsSync(path.join(ws, "audio", "old.mp3")) && fs.existsSync(path.join(ws, "audio", "keep", "intro.mp3")));
	await voice(call("release_files", { remove: ["projects/plan.md"] }));
	await assert.rejects(h.pine.agents.planClean("voice", ["projects"]));
	const listed = await h.pine.agents.workspaceFiles("voice");
	const projects = listed.entries.find((e) => e.path === "projects/");
	assert.deepEqual([Boolean(projects?.own), projects?.released], [true, undefined], "protected, and not released");

	// Cleaning up now, asked by its owner: its own run does not count as working.
	const tmp = path.join(h.home, "sandbox", "voice", "tmp");
	aged(path.join(tmp, "old.wav"), 30);
	await voice(call("cleanup", { now: true }));
	assert.deepEqual(fs.readdirSync(tmp), []);
	// And taking files of its own workspace away now, into its trash; its own files and what is protected stay.
	fs.writeFileSync(path.join(ws, "draft.txt"), "d");
	await voice(call("cleanup", { remove: ["MEMORY.md"] }), call("cleanup", { remove: ["projects/plan.md"] }), call("cleanup", { remove: ["draft.txt"] }));
	assert.deepEqual(["MEMORY.md", "projects/plan.md", "draft.txt"].map((n) => fs.existsSync(path.join(ws, n))), [true, true, false]);
	assert.ok(fs.existsSync(path.join(trashDir(h.home, "voice"), "draft.txt")), "it waits in pine's trash");
	assert.equal(asked.length, 2, "cleaning up and removing its own files ask nobody");
});

test("cleanup: the main agent sets another agent's cleanup with that agent's own tool, cleans up for it, and goes through all workspaces now", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {}, asks: { agent: { cleanup: { tidy: "ask" } } } } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const main = async (...tools: any[]) => {
		await h.pine.agents.run({ agent: "main", session: "admin", prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	await h.pine.agents.tidy();
	await main(call("cleanup", { agent: "voice", protect: ["projects"], receivedDays: 30 }));
	assert.deepEqual([h.pine.cfg.agents.voice.cleanup.protect, h.pine.cfg.agents.voice.cleanup.receivedDays, h.pine.cfg.agents.main.cleanup.protect], [["projects"], 30, []]);
	assert.equal(asked.length, 0);
	await main(call("cleanup", { agent: "voice", idleDays: 3 }));
	assert.deepEqual([asked.length, cleanupOf(h.pine.cfg, h.pine.cfg.agents.voice).idleDays], [1, 3]);
	// Taking another agent's files away goes through clean_workspace, where that agent has to have released them.
	aged(path.join(h.workspace("voice"), "x.txt"), 30);
	await main(call("cleanup", { agent: "voice", remove: ["x.txt"] }));
	assert.ok(fs.existsSync(path.join(h.workspace("voice"), "x.txt")));
	const tmp = path.join(h.home, "sandbox", "voice", "tmp");
	aged(path.join(tmp, "old.wav"), 30);
	await main(call("cleanup", { agent: "voice", now: true }));
	assert.deepEqual(fs.readdirSync(tmp), []);
	// update_agent no longer has a road of its own for this.
	assert.doesNotMatch(await h.about("update_agent"), /"cleanup"/);

	// The whole tidying now: in this conversation, with the owner there, so an agent whose tidying asks is in it, and one
	// with nothing old enough is skipped. No run of its own is started, and the next one by itself is a week from now.
	for (const a of ["voice", "asks"]) aged(path.join(h.workspace(a), "old.txt"), 40);
	const kv = (h.pine as any).agents.kv;
	const { due, skipped } = await h.pine.agents.reviewDue(true);
	assert.deepEqual([[...due].sort(), skipped.map((s) => s.agent)], [["asks", "voice"], ["main"]]);
	assert.deepEqual((await h.pine.agents.reviewDue(false)).due, ["voice"], "with nobody there, one whose tidying asks is left out");
	const longAgo = Date.now() - 6 * DAY;
	kv.set("chore:review", longAgo);
	const before = h.pine.tasks.list({ agent: "main", limit: 50 }).length;
	await main(call("cleanup", { review: true, dry: true, days: 2 }));
	assert.equal(kv.get("chore:review"), longAgo, "only showing what would go is no review");
	await main(call("cleanup", { review: true }));
	assert.equal(h.pine.tasks.list({ agent: "main", limit: 50 }).length, before + 2, "no run of its own: only this conversation's");
	assert.ok(kv.get("chore:review") > longAgo);
	// Only the main agent starts it.
	await h.pine.agents.run({ agent: "voice", prompt: "only voice says this", ...owner });
	// The voice run's own request: the main agent's conversation may still be making one of its own.
	const asksVoice = h.mock.state.requests.filter((r: any) => JSON.stringify(r.body.messages ?? []).includes("only voice says this"));
	assert.ok(asksVoice.length > 0);
	assert.doesNotMatch(JSON.stringify(asksVoice.at(-1).body.tools ?? []), /"review"/);
});

test("cleanup: in a run pine started by itself, an agent's cleanup does not change to delete sooner", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {} } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => void asked.push(e.payload));
	const unattended = async (name: string, conversationDays: number) => {
		h.mock.state.scripts[name] = [{ tools: [call("cleanup", { conversationDays })] }, { text: "done" }];
		const task = h.pine.agents.submit({ agent: "main", session: "new", kind: "notify", trust: "owner", prompt: `[from pine] @@REF:${name}@@`, unattended: true } as any);
		await until(() => ["done", "failed"].includes(h.pine.tasks.get(task.id)!.status), 8000, "the run to end");
	};
	await unattended("sooner", 1);
	assert.deepEqual([cleanupOf(h.pine.cfg, h.pine.cfg.agents.main).conversationDays, asked.length], [7, 0], "refused, and nobody asked");
	await unattended("longer", 60);
	assert.deepEqual([h.pine.cfg.agents.main.cleanup.conversationDays, asked.length], [60, 0]);
});

test("cleanup: the control API says what pine's home holds, tidies now, empties a place, and changes an agent's cleanup", async (t) => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {}, voice: {} } } as any);
	t.after(() => h.close());
	const call = async (method: string, url: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${url}`, { method, headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
		return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
	};
	await h.pine.agents.tidy();
	const home = path.join(h.home, "sandbox", "voice");
	aged(path.join(home, "tmp", "old.wav"), 30);
	aged(path.join(home, ".npm", "_cacache", "blob"), 1, Buffer.alloc(4096));
	aged(path.join(trashDir(h.home, "voice"), "gone.txt"), 0, "12345");

	let st = (await call("GET", "/storage")).body;
	const voice = () => st.agents.find((a: any) => a.id === "voice");
	assert.deepEqual([voice().caches, voice().trash, voice().scratch > 0, voice().cleanup.cacheMb, voice().own], [4096, 5, true, 1024, []]);
	assert.deepEqual(Object.keys(st.pine).sort(), ["database", "log", "media", "peers", "shares", "snapshots", "sources", "thumbs"]);

	const tidied = (await call("POST", "/storage/tidy", {})).body;
	assert.equal(tidied.scratch, 1, "the temp file was thirty days old");
	assert.deepEqual((await call("POST", "/storage/clear", { agent: "voice", what: "caches" })).body, { freed: 4096 });
	assert.deepEqual((await call("POST", "/storage/clear", { agent: "voice", what: "trash" })).body, { freed: 5 });
	assert.equal((await call("POST", "/storage/clear", { agent: "voice", what: "workspace" })).status, 400);
	assert.equal((await call("POST", "/storage/clear", { agent: "nobody", what: "caches" })).status, 404);
	st = (await call("GET", "/storage")).body;
	assert.deepEqual([voice().caches, voice().trash, voice().scratch], [0, 0, 0]);
	assert.equal((await call("POST", "/worktrees/remove", { path: h.home, how: "discard" })).status, 409);
	assert.equal((await call("POST", "/worktrees/remove", { path: h.home, how: "burn" })).status, 400);

	// An agent's own numbers, as its page sends them, and what its page reads back.
	assert.equal((await call("POST", "/agents/voice/update", { cleanup: { conversationDays: 2, folders: { audio: 1 } } })).status, 200);
	const detail = (await call("GET", "/agents/voice/detail")).body;
	assert.deepEqual([detail.cleanup, detail.defaultCleanup], [{ conversationDays: 2, folders: { audio: 1 }, protect: [] }, { conversationDays: 7, archiveDays: 7, ephemeralDays: 1, runDays: 7, scratchDays: 7, cacheMb: 1024, trashDays: 7, idleDays: 14, receivedDays: 7, designDays: 30, tidy: "auto" }]);
	assert.equal((await call("POST", "/agents/voice/update", { cleanup: { folders: { "../x": 1 } } })).status, 400);
	// And pine's own, among its settings.
	assert.equal((await call("POST", "/settings", { key: "cleanup.worktreeDays", value: "30" })).body.now, "30");
	assert.equal(h.pine.cfg.cleanup.worktreeDays, 30);
	assert.ok((await call("GET", "/settings")).body.some((x: any) => x.key === "cleanup.cacheMb" && x.now === "1024"));
});

test("cleanup: a notice tells of a worktree that was left behind, with a number and nothing else, until it is seen or settled", async (t) => {
	const { dir, db } = scratchDb(t);
	const { Kv } = await import("../src/store.ts");
	const notices = new Notices({ home: dir } as any, new Kv(db), async () => ({ version: "1.0.0", browser: true, chrome: { browsers: [], connected: false, store: undefined } }) as any);
	assert.deepEqual(await notices.open(), []);
	notices.worktreeLeft();
	notices.worktreeLeft();
	const [n] = await notices.open();
	assert.deepEqual([n.id, n.kind, n.action?.do], ["worktrees", "news", "storage"]);
	assert.match(n.title, /\b2\b/, "it says how many");
	assert.deepEqual(await notices.answer("worktrees", "seen"), []);
	notices.worktreeLeft();
	assert.deepEqual((await notices.open()).map((x) => x.id), ["worktrees"], "a new one is told again");
	notices.worktreesSettled();
	assert.deepEqual(await notices.open(), []);
});

// Everything pine does to a repository it does through git in its helper sandbox, so it needs one.
const boxed = { skip: !sandboxAvailable() };

/** A repository somewhere in the account, as the owner would open one for a conversation. */
function repository(t: { after(fn: () => void): void }): { dir: string; git: (...args: string[]) => string } {
	const dir = scratch(t, os.homedir());
	const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }).toString();
	fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "first");
	return { dir, git };
}

test("cleanup: a worktree nobody works in goes once its work is merged, is folded when its days are up, and its work is never dropped", boxed, async (t) => {
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	const { dir, git } = repository(t);
	const m = h.pine.agents;
	const bash = (command: string) => call("bash", { command });
	const run = (session: string, steps: any[]) => m.run({ agent: "main", prompt: mockMsg(steps), session, ...owner });
	const left = async (session: string, command: string) => {
		await m.setFolder("main", session, dir);
		const w = await m.makeWorktree("main", session);
		await run(session, [{ tools: [bash(command)] }]);
		assert.equal((await m.removeSession("main", session)).worktree, w.path);
		return w;
	};
	const commit = "git -c user.name=a -c user.email=a@example.com -c commit.gpgsign=false";

	// One with a commit that main lacks, one with a file that is not committed.
	const done = await left("done", `echo NEW > a.txt && ${commit} commit -qam work`);
	const half = await left("half", "echo half > half.txt");
	assert.ok((await h.pine.notices.open()).some((n) => n.id === "worktrees"), "the owner is told");
	assert.deepEqual(await m.tidyWorktrees(), { removed: 0, folded: 0 }, "both hold work: they stay");
	assert.deepEqual((await m.storage()).orphans.map((o) => o.branch).sort(), ["pine/done", "pine/half"]);

	// The owner merges the one by hand: at the next tidying it is gone, branch and all.
	git("merge", "-q", "--ff-only", "pine/done");
	assert.deepEqual(await m.tidyWorktrees(), { removed: 1, folded: 0 });
	assert.ok(!fs.existsSync(done.path) && fs.existsSync(path.join(half.path, "half.txt")));
	assert.doesNotMatch(git("branch", "--list", "pine/*"), /pine\/done/);

	// The other waits for its days, then is folded: the folder goes, what was open is on its branch.
	h.pine.cfg.cleanup.worktreeDays = 5;
	assert.deepEqual(await m.tidyWorktrees(), { removed: 0, folded: 0 });
	const kv = (h.pine as any).agents.kv;
	const key = kv.keys("orphan:").find((k: string) => kv.get(k)?.tree);
	kv.set(key, { ...kv.get(key), left: Date.now() - 6 * DAY });
	assert.deepEqual(await m.tidyWorktrees(), { removed: 0, folded: 1 });
	assert.ok(!fs.existsSync(half.path));
	assert.equal(git("show", "pine/half:half.txt").trim(), "half");
	assert.deepEqual((await m.storage()).orphans, []);
	assert.equal((await h.pine.notices.open()).some((n) => n.id === "worktrees"), false, "nothing is left to tell");

	// One git lists that this pine has no note of may be another pine's, working in the same repository: no rule
	// touches it, though it holds nothing main lacks. It is listed, and the owner's hand settles it.
	await m.setFolder("main", "other", dir);
	const other = await m.makeWorktree("main", "other");
	kv.set("worktree:main:other", null);
	await m.setFolder("main", "other", null);
	assert.deepEqual(await m.tidyWorktrees(), { removed: 0, folded: 0 });
	assert.ok(fs.existsSync(other.path));
	assert.deepEqual((await m.storage()).orphans.map((o) => [o.branch, o.left]), [["pine/other", undefined]]);
	assert.deepEqual(await m.removeOrphan(other.path, "fold"), {}, "folded by the owner: it held nothing, so no branch is left");
	assert.ok(!fs.existsSync(other.path));

	// The owner's own hand: fold, or discard with everything on it.
	const mine = await left("mine", "echo mine > mine.txt");
	await assert.rejects(m.removeOrphan(dir, "discard"), Error, "the repository itself is no worktree");
	assert.ok(fs.existsSync(path.join(dir, "a.txt")));
	assert.deepEqual(await m.removeOrphan(mine.path, "discard"), {});
	assert.ok(!fs.existsSync(mine.path));
	assert.doesNotMatch(git("branch", "--list", "pine/*"), /pine\/mine/);
});

test("cleanup: a sub-agent's worktree that a stopped pine left is finished like its run would have, and a merged sub-agent branch is deleted", boxed, async (t) => {
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	const { dir, git } = repository(t);
	const m = h.pine.agents;
	const tree = await m.taskWorktree(dir, "talk-sub");
	fs.writeFileSync(path.join(tree.path, "made.txt"), "by a sub-agent\n");
	// pine stops before the call that started it gathers its work, and starts again.
	await h.restart();
	await until(async () => !fs.existsSync(tree.path), 8000, "the left worktree to be tidied at the start");
	assert.equal(git("show", "pine/talk-sub:made.txt").trim(), "by a sub-agent", "what it did is on its branch");
	// The conversation merges the branch and forgets to delete it.
	git("merge", "-q", "--ff-only", "pine/talk-sub");
	await h.pine.agents.tidyWorktrees();
	assert.equal(git("branch", "--list", "pine/*").trim(), "");
});

test("cleanup: an agent asked in a review hangs under the owner's conversation; what would go is shown first; the owner's number of days and their yes take what is too new", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {}, fresh: {} } } as any);
	t.after(() => h.close());
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const main = async (...tools: any[]) => {
		await h.pine.agents.run({ agent: "main", session: "admin", prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	await h.pine.agents.tidy();
	const ws = h.workspace("voice");
	const speech = ["speech-1.wav", "speech-2.wav", "speech-3.wav"];
	aged(path.join(ws, "old.txt"), 30);
	for (const name of speech) aged(path.join(ws, name), 5);
	aged(path.join(h.workspace("fresh"), "today.txt"), 0);
	const there = (name: string) => fs.existsSync(path.join(ws, name));

	const { due, skipped } = await h.pine.agents.reviewDue(true);
	assert.deepEqual([due, skipped.map((s) => s.agent).sort()], [["voice"], ["fresh", "main"]], "nothing in fresh is old enough");

	// The agent's run is a sub-run of the owner's conversation, so the owner can open it there.
	await main(call("workspace_files", { agent: "voice", ask: true }));
	const child = h.pine.tasks.list({ agent: "voice", limit: 20 }).find((x: any) => x.parent !== undefined)!;
	const asking = h.pine.tasks.get(child.parent!)!;
	assert.deepEqual([asking.agent, asking.session], ["main", "admin"]);

	// The agent says that its new files can go: only their age keeps them.
	await h.pine.agents.run({ agent: "voice", session: "own", prompt: mockMsg([{ tools: [call("release_files", { remove: speech })] }]), ...owner });
	const plan = await h.pine.agents.planClean("voice", speech);
	assert.deepEqual([plan.targets.length, plan.left.map((l) => [l.path, l.young])], [0, speech.map((s) => [s, true])]);
	assert.deepEqual((await h.pine.agents.planClean("voice", speech, { idleDays: 2 })).targets.map((x) => x.path), speech, "with fewer days they go");

	// Only shown: nothing goes and nobody is asked, with or without a number of days.
	await main(call("clean_workspace", { agent: "voice", remove: speech, dry: true }));
	await main(call("clean_workspace", { agent: "voice", remove: speech, dry: true, days: 2 }));
	assert.deepEqual([speech.every(there), asked.length], [true, 0]);

	// The owner's number for this time: sooner than the setting, so they confirm the list, and the setting stays.
	await main(call("clean_workspace", { agent: "voice", remove: ["speech-1.wav"], days: 2 }));
	assert.deepEqual([asked.length, there("speech-1.wav"), cleanupOf(h.pine.cfg, h.pine.cfg.agents.voice).idleDays], [1, false, 14]);
	// Or without a number: what only its age keeps stays, until the owner says yes to it.
	await main(call("clean_workspace", { agent: "voice", remove: ["speech-2.wav"] }));
	assert.deepEqual([asked.length, there("speech-2.wav")], [1, true]);
	await main(call("clean_workspace", { agent: "voice", remove: ["speech-2.wav"], ask: true }));
	assert.deepEqual([asked.length, there("speech-2.wav")], [2, false]);

	// Nobody there: no number of days, and no review of its own inside pine's.
	const kv = (h.pine as any).agents.kv;
	const longAgo = Date.now() - 6 * DAY;
	kv.set("chore:review", longAgo);
	h.mock.state.scripts.weekly = [{ tools: [call("clean_workspace", { agent: "voice", remove: ["speech-3.wav"], days: 1 })] }, { tools: [call("cleanup", { review: true })] }, { text: "done" }];
	const task = h.pine.agents.submit({ agent: "main", session: "new", kind: "notify", trust: "owner", prompt: "[from pine] @@REF:weekly@@", unattended: true } as any);
	await until(() => ["done", "failed"].includes(h.pine.tasks.get(task.id)!.status), 8000, "the run to end");
	assert.deepEqual([there("speech-3.wav"), asked.length, kv.get("chore:review")], [true, 2, longAgo]);
});

test("cleanup: a program that read most of a workspace at once (a backup, a copy) is no use of the files", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, voice: {} } } as any);
	t.after(() => h.close());
	const main = async (...tools: any[]) => {
		await h.pine.agents.run({ agent: "main", session: "admin", prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	await h.pine.agents.tidy();
	const ws = h.workspace("voice");
	const scan = new Date(Date.now() - 3_600_000);
	for (let i = 0; i < 8; i++) {
		const f = path.join(ws, `take-${i}.wav`);
		aged(f, 30);
		fs.utimesSync(f, scan, new Date(Date.now() - 30 * DAY));
	}
	// One file read by itself, an hour later than the pass: that is a use.
	const read = path.join(ws, "read.wav");
	aged(read, 30);
	fs.utimesSync(read, new Date(Date.now() - 600_000), new Date(Date.now() - 30 * DAY));
	await h.pine.agents.run({ agent: "voice", session: "own", prompt: mockMsg([{ tools: [call("release_files", { remove: ["take-0.wav", "read.wav"] })] }]), ...owner });
	const { entries } = await h.pine.agents.workspaceFiles("voice");
	const readOf = (name: string) => entries.find((e) => e.path === name)?.read;
	assert.equal(readOf("take-0.wav"), 0, "the pass is not a read");
	assert.ok(readOf("read.wav")! > 0);
	await main(call("clean_workspace", { agent: "voice", remove: ["take-0.wav", "read.wav"] }));
	assert.deepEqual([fs.existsSync(path.join(ws, "take-0.wav")), fs.existsSync(read)], [false, true]);
});

test("cleanup: symlinked bases preserve kept files in removeOld, removeAll unlinks symlinks safely, emptyTrash(0) clears future timestamps, scanMinutes marks full 3-minute window, and streaming rollLog handles multi-MB files", async (t) => {
	// 1. Symlinked ancestor in removeOld & removeAll (like macOS /var -> /private/var)
	if (process.platform !== "win32") {
		const root = scratch(t);
		const realRoot = path.join(root, "real");
		const linkRoot = path.join(root, "link");
		const realSub = path.join(realRoot, "sub");
		const linkSub = path.join(linkRoot, "sub");
		const outside = path.join(root, "outside.txt");
		fs.mkdirSync(realSub, { recursive: true });
		fs.symlinkSync(realRoot, linkRoot);
		fs.writeFileSync(outside, "untouched");
		const oldKeep = path.join(realSub, "keep.txt");
		const oldDrop = path.join(realSub, "drop.txt");
		aged(oldKeep, 10);
		aged(oldDrop, 10);
		// Pass the non-realpath symlinked ancestor path for base, dir, and keep
		const removed = await removeOld(linkRoot, linkSub, 1, [path.join(linkSub, "keep.txt")]);
		assert.equal(removed, 1);
		assert.ok(fs.existsSync(oldKeep), "kept file survives when base/dir/keep traverse a symlinked ancestor");
		assert.ok(!fs.existsSync(oldDrop), "old non-kept file removed");

		// removeAll on a symlink inside a symlinked ancestor deletes the link, never its outside target
		const sym = path.join(realSub, "escape");
		fs.symlinkSync(outside, sym);
		await removeAll(linkRoot, [path.join(linkSub, "escape")]);
		assert.ok(!fs.existsSync(sym) && !fs.lstatSync(outside).isSymbolicLink());
		assert.equal(fs.readFileSync(outside, "utf8"), "untouched");
	}

	// 2. emptyTrash with days=0 clears future-skewed timestamps
	const tRoot = scratch(t);
	const tMeta = path.join(scratch(t), "trash.json");
	const ws = scratch(t);
	fs.writeFileSync(path.join(ws, "future.txt"), "x");
	await toTrash(tRoot, "agent1", ws, [nameIn(ws, "future.txt")], { now: Date.now() + 7 * DAY, metaFile: tMeta });
	assert.equal(await emptyTrash(tRoot, "agent1", 0, tMeta), 1);
	assert.ok(!fs.existsSync(path.join(tRoot, "agent1")));

	// 3. scanMinutes marks boundary minutes m-1 and m+1 in a 3-minute scan burst
	const scanDir = scratch(t);
	const baseMin = Math.floor((Date.now() - 3_600_000) / 60_000);
	const mtime = new Date(Date.now() - 30 * DAY);
	let n = 0;
	for (const offset of [-1, 0, 1]) {
		for (let i = 0; i < 3; i++) {
			const f = path.join(scanDir, `f-${n++}.txt`);
			fs.writeFileSync(f, "x");
			fs.utimesSync(f, new Date((baseMin + offset) * 60_000 + 5_000), mtime);
		}
	}
	const solo = path.join(scanDir, "solo.txt");
	fs.writeFileSync(solo, "x");
	fs.utimesSync(solo, new Date((baseMin + 20) * 60_000 + 5_000), mtime);
	const marked = await scanMinutes(scanDir);
	assert.deepEqual([marked.has(baseMin - 1), marked.has(baseMin), marked.has(baseMin + 1), marked.has(baseMin + 20)], [true, true, true, false]);

	// 4. Streaming rollLog over multi-chunk (>1 MB) log keeps newer half on a line boundary
	const logDir = scratch(t);
	const logFile = path.join(logDir, "pine.log");
	const line = "2026-01-01T00:00:00Z INFO " + "a".repeat(1000) + "\n";
	const totalLines = 2500; // ~2.56 MB > 2 MB cap
	fs.writeFileSync(logFile, Array.from({ length: totalLines }, (_, i) => `${String(i).padStart(5, "0")} ${line}`).join(""));
	assert.equal(rollLog(logFile, 2), true);
	const kept = fs.readFileSync(logFile, "utf8");
	assert.ok(Buffer.byteLength(kept) <= 2 * 1024 * 1024);
	assert.ok(/^\d{5} 2026-/.test(kept), "starts cleanly on a line boundary");
	assert.ok(kept.includes(`${String(totalLines - 1).padStart(5, "0")} `), "keeps the newest lines");
});

test("cleanup: config validation rejects fractional cleanup values and legacy limits.eventRetentionDays: 0", (t) => {
	const home = scratch(t);
	const write = (cfg: any) => fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify(cfg));
	write({ cleanup: { conversationDays: 1.5 } });
	assert.throws(() => loadConfig(home), ConfigError);
	write({ cleanup: { eventDays: 2.5 } });
	assert.throws(() => loadConfig(home), ConfigError);
	write({ limits: { eventRetentionDays: 0 } });
	assert.throws(() => loadConfig(home), ConfigError);
	write({ cleanup: { conversationDays: 7 } });
	const agentDir = path.join(home, "agents", "a");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify({ cleanup: { folders: { audio: 1.5 } } }));
	assert.throws(() => loadConfig(home), ConfigError);
	fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify({ cleanup: { folders: { audio: 3651 } } }));
	assert.throws(() => loadConfig(home), ConfigError);
	fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify({ cleanup: { folders: { audio: 3 }, protect: ["keep.txt"] } }));
	const loaded = loadConfig(home);
	assert.deepEqual(loaded.agents.a.cleanup.folders, { audio: 3 });
	assert.deepEqual(loaded.agents.a.cleanup.protect, ["keep.txt"]);
});

test("cleanup: security & mode gating — null reset asks approval, remove/now ask in manual/tainted/trashDays=0, plan mode allows read-only cleanup and blocks workspace_files(ask)", async (t) => {
	// Plan-mode classification checks
	const ctx: any = { workspace: "/tmp", home: "/tmp", reachable: () => true };
	assert.deepEqual(classify("cleanup", {}, ctx), { cls: "look" });
	assert.deepEqual(classify("cleanup", { now: true }, ctx), { cls: "setup" });
	assert.deepEqual(classify("cleanup", { remove: ["a.txt"] }, ctx), { cls: "setup" });
	assert.deepEqual(classify("workspace_files", { agent: "voice" }, ctx), { cls: "look" });
	assert.deepEqual(classify("workspace_files", { agent: "voice", ask: true }, ctx), { cls: "setup" });

	const h = await harness({
		pine: { main: "main", cleanup: { conversationDays: 7, trashDays: 0 } },
		agents: { main: {}, worker: { agent: { mode: "auto", cleanup: { conversationDays: 30, trashDays: 0 } } } },
	} as any);
	t.after(() => h.close());
	await h.pine.agents.tidy();
	const ws = h.workspace("worker");
	fs.writeFileSync(path.join(ws, "a.txt"), "hello");
	fs.writeFileSync(path.join(ws, "b.txt"), "world");

	let allow = false;
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow, "test");
	});
	const worker = async (session: string, ...tools: any[]) => {
		await h.pine.agents.run({ agent: "worker", session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};

	// 1. Passing null cannot bypass approval; passing "default" (7 < 30 -> deletes sooner) MUST ask approval
	await worker("s1", call("cleanup", { conversationDays: null }));
	assert.equal(cleanupOf(h.pine.cfg, h.pine.cfg.agents.worker).conversationDays, 30, "null cannot lower retention");
	await worker("s1", call("cleanup", { conversationDays: "default" }));
	assert.equal(asked.length, 1, "default reset that lowers retention requires approval");
	assert.equal(cleanupOf(h.pine.cfg, h.pine.cfg.agents.worker).conversationDays, 30, "denied reset leaves retention unchanged");

	// 2. remove when trashDays === 0 asks approval even in auto mode
	await worker("s1", call("cleanup", { remove: ["a.txt"] }));
	assert.equal(asked.length, 2, "permanent remove (trashDays=0) asks approval");
	assert.ok(fs.existsSync(path.join(ws, "a.txt")), "denied remove leaves file intact");
	allow = true;
	await worker("s1", call("cleanup", { remove: ["a.txt"] }));
	assert.equal(asked.length, 3);
	assert.ok(!fs.existsSync(path.join(ws, "a.txt")), "approved permanent remove deletes file");

	// 3. In manual mode, now: true and remove ask approval even when trashDays > 0
	h.pine.cfg.agents.worker.cleanup.trashDays = 7;
	h.pine.agents.setMode("worker", "manual");
	allow = false;
	await worker("s2", call("cleanup", { now: true }));
	assert.equal(asked.length, 4, "manual mode asks before cleanup now");
	await worker("s2", call("cleanup", { remove: ["b.txt"] }));
	assert.equal(asked.length, 5, "manual mode asks before cleanup remove");
	assert.ok(fs.existsSync(path.join(ws, "b.txt")));

	// 4. Non-array protect rejected cleanly; leading/trailing slashes normalized
	h.pine.agents.setMode("worker", "auto");
	allow = true;
	await worker("s3", call("cleanup", { protect: { bad: 1 } }));
	assert.deepEqual(cleanupOf(h.pine.cfg, h.pine.cfg.agents.worker).protect, [], "non-array protect rejected");
	await worker("s3", call("cleanup", { protect: ["/keep-dir/"] }));
	assert.deepEqual(cleanupOf(h.pine.cfg, h.pine.cfg.agents.worker).protect, ["keep-dir"]);
});

test("cleanup: workspace tidying keeps child keep-marked files inside released folders, dry-run does not mutate verdicts, rename preserves verdicts, reviewDue skips protected/swept files, and subfolder waits surface", async (t) => {
	const h = await harness({
		pine: { main: "main" },
		agents: {
			main: {},
			voice: { agent: { cleanup: { tidy: "auto", idleDays: 7, folders: { swept: 3 }, protect: ["safe"] } } },
		},
	} as any);
	t.after(() => h.close());
	await h.pine.agents.tidy();
	const ws = h.workspace("voice");

	// Only protected and swept old files exist -> reviewDue should skip voice
	aged(path.join(ws, "safe", "old.txt"), 30);
	aged(path.join(ws, "swept", "old.txt"), 30);
	const skippedOnly = await h.pine.agents.reviewDue(true);
	assert.deepEqual(skippedOnly.due, [], "protected subtrees and swept folders do not trigger review");

	// Add released folder with one kept child and one old sibling
	aged(path.join(ws, "media", "intro.mp3"), 30);
	aged(path.join(ws, "media", "old.mp3"), 30);
	await h.pine.agents.run({
		agent: "voice",
		session: "chat1",
		prompt: mockMsg([{ tools: [call("release_files", { remove: ["media"], keep: ["media/intro.mp3"] })] }]),
		...owner,
	});

	// Dry-run with now: true must NOT wipe kept verdicts from KV
	const dryPlan = await h.pine.agents.planClean("voice", ["media/intro.mp3"], { self: true, now: true });
	assert.equal(dryPlan.targets.length, 1);
	const kv = (h.pine as any).agents.kv;
	assert.ok(kv.get("verdict:voice")?.kept?.["media/intro.mp3"], "planClean({ now: true }) does not mutate verdict before cleanWorkspace");

	// Auto tidying of released folder cleans old.mp3 while preserving kept intro.mp3
	const plan = await h.pine.agents.planClean("voice", ["media"]);
	assert.deepEqual(plan.targets.map((x) => x.path), ["media/old.mp3"]);
	assert.ok(plan.left.some((l) => l.folder === "media" && !l.young && /relies on/i.test(l.why)));
	await h.pine.agents.cleanWorkspace(plan);
	assert.equal(fs.existsSync(path.join(ws, "media", "old.mp3")), false);
	assert.equal(fs.existsSync(path.join(ws, "media", "intro.mp3")), true);

	// Renaming a conversation rekeys verdict released.by so the renamed session stays cleared
	aged(path.join(ws, "notes", "draft.txt"), 30);
	await h.pine.agents.run({
		agent: "voice",
		session: "proj",
		prompt: mockMsg([{ text: "finished notes/draft.txt", tools: [call("release_files", { remove: ["notes/draft.txt"] })] }]),
		...owner,
	});
	await h.pine.agents.renameSession("voice", "proj", "proj-v2");
	const afterRename = kv.get("verdict:voice")?.released?.["notes/draft.txt"]?.by ?? {};
	assert.ok("proj-v2" in afterRename && !("proj" in afterRename), "verdict by map rekeyed on session rename");

	// Subfolder usage surfaces on the parent folder's waits in workspaceFiles()
	aged(path.join(ws, "bundle", "part.bin"), 30);
	await h.pine.agents.run({
		agent: "voice",
		session: "sub-user",
		prompt: mockMsg([{ text: "working with bundle/part.bin right now" }]),
		...owner,
	});
	const top = await h.pine.agents.workspaceFiles("voice");
	const bundleEntry = top.entries.find((e) => e.path === "bundle/");
	assert.ok(bundleEntry?.waits?.includes("sub-user"), "folder waits includes conversation that used a nested file");

	// Generic nested filename does not falsely match bare name in another folder
	aged(path.join(ws, "siteA", "index.html"), 30);
	aged(path.join(ws, "siteB", "index.html"), 30);
	await h.pine.agents.run({
		agent: "voice",
		session: "web",
		prompt: mockMsg([{ text: "edited siteA/index.html" }]),
		...owner,
	});
	const siteB = await h.pine.agents.workspaceFiles("voice", "siteB");
	const idxB = siteB.entries.find((e) => e.path === "siteB/index.html");
	assert.equal(idxB?.used ?? 0, 0, "generic nested index.html does not match mention of siteA/index.html");
});

test("cleanup: conversations kept for routes/goals/swarms, old one-off tasks pruned by eventDays, and source removal/stopped-source pruning cleans received files", async (t) => {
	const h = await harness({
		pine: {
			main: "main",
			cleanup: { conversationDays: 5, eventDays: 10, receivedDays: 3 },
			routes: [{ name: "r1", on: ["ping"], agent: "main", session: "routed-sess", prompt: "hi" }],
		},
		agents: { main: {} },
	} as any);
	t.after(() => h.close());
	const m = h.pine.agents;

	// 1. Routed, goal, and swarm conversations never expire
	for (const s of ["routed-sess", "goal-sess", "swarm-sess", "plain-sess"]) {
		await m.run({ agent: "main", session: s, prompt: "hi", ...owner });
	}
	(m as any).goals.set("main", "goal-sess", { objective: "finish", status: "active", round: 1, rounds: 10, idle: 0, maxIdle: 3, started: Date.now() });
	(m as any).swarms.set("main", "swarm-sess", { objective: "swarm", status: "waiting", board: "b", round: 1, rounds: 5, workers: [], started: Date.now() });
	const convs = m.conversations("main");
	const exp = (s: string) => convs.find((c) => c.session === s)?.expires;
	assert.equal(exp("routed-sess"), undefined, "routed session never expires");
	assert.equal(exp("goal-sess"), undefined, "active goal session never expires");
	assert.equal(exp("swarm-sess"), undefined, "waiting swarm session never expires");
	assert.ok(exp("plain-sess") !== undefined, "plain session expires normally");

	// 2. pruneOneOff removes old standalone one-off task rows while preserving conversation-parented sub-agents
	const solo = await m.run({ agent: "main", session: "new", prompt: "solo", ...owner });
	const talk = await m.run({ agent: "main", session: "plain-sess", prompt: "parent", ...owner });
	const child = await m.run({ agent: "main", session: "new", prompt: "child", parent: h.pine.tasks.get(talk.id), ...owner } as any);
	(h.pine.tasks as any).db.prepare("UPDATE tasks SET finished = ? WHERE id IN (?, ?)").run(Date.now() - 20 * DAY, solo.id, child.id);
	assert.equal(m.pruneOneOff(10 * DAY), 1, "only standalone one-off row pruned");
	assert.equal(h.pine.tasks.get(solo.id), undefined, "old standalone one-off task row removed");
	assert.ok(h.pine.tasks.get(child.id), "conversation-parented sub-agent row preserved");

	// 3. Stopped source received files are pruned during pruneReceived, and source removal deletes its data dir immediately
	const srcDir = path.join(h.home, "data", "sources", "mail_stopped");
	const filesDir = path.join(srcDir, "files");
	fs.mkdirSync(filesDir, { recursive: true });
	aged(path.join(filesDir, "old.pdf"), 10);
	aged(path.join(filesDir, "new.pdf"), 1);
	h.pine.cfg.sources["mail_stopped"] = { type: "mail", enabled: false, options: {} } as any;
	assert.equal(h.pine.sources.pruneReceived(), 1, "stopped source still pruned by receivedDays");
	assert.equal(fs.existsSync(path.join(filesDir, "old.pdf")), false);
	assert.equal(fs.existsSync(path.join(filesDir, "new.pdf")), true);
	await h.pine.sources.remove(undefined, "mail_stopped");
	assert.equal(fs.existsSync(srcDir), false, "removing a source deletes its received files dir immediately");
});

test("cleanup: centralized trash API lists across agents, previews via /home/file, restores with kept verdict, deletes one, empties all, and follows agent rename/remove", async (t) => {
	const h = await harness({ pine: { http: { port: 0 }, main: "main" }, agents: { main: {}, coder: {}, scout: {} } } as any);
	t.after(() => h.close());
	const req = async (method: string, url: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${url}`, {
			method,
			headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
	};
	await h.pine.agents.tidy();
	const coderWs = h.workspace("coder");
	const scoutWs = h.workspace("scout");
	aged(path.join(coderWs, "nonsense.txt"), 30, "hello coder");
	aged(path.join(coderWs, "bundle", "a.txt"), 30, "nested-a");
	aged(path.join(scoutWs, "document.md"), 30, "# scout doc");

	// Trash files into ~/.pine/trash/<agent>/...
	const tRoot = trashDir(h.home);
	const tMeta = trashMetaFile(h.pine.cfg);
	await toTrash(tRoot, "coder", coderWs, [nameIn(coderWs, "nonsense.txt"), nameIn(coderWs, "bundle")], { now: Date.now() - 1000, metaFile: tMeta });
	await toTrash(tRoot, "scout", scoutWs, [nameIn(scoutWs, "document.md")], { now: Date.now(), metaFile: tMeta });

	// GET /storage/trash lists all items across agents, newest first
	const listed = (await req("GET", "/storage/trash")).body;
	assert.equal(listed.root, tRoot);
	assert.equal(listed.items.length, 3);
	assert.deepEqual(
		listed.items.map((i: any) => `${i.agent}/${i.path}`),
		["scout/document.md", "coder/bundle", "coder/nonsense.txt"],
	);
	assert.equal(listed.items[1].folder, true);
	assert.equal(listed.items[1].files, 1);

	// The existing home viewer reads trashed files read-only (locked: "pine") and lists trashed folders
	const preview = (await req("GET", `/home/file?path=${encodeURIComponent("trash/scout/document.md")}`)).body;
	assert.equal(preview.text, "# scout doc");
	assert.equal(preview.locked, "pine");
	const folderTree = (await req("GET", `/home/tree?path=${encodeURIComponent("trash/coder/bundle")}`)).body;
	assert.deepEqual(folderTree.entries.map((e: any) => e.name), ["a.txt"]);

	// Put back restores to original workspace path AND marks the path kept so auto-tidy won't re-trash it
	h.pine.agents.releaseFiles("coder", { remove: [] });
	const putBack = await req("POST", "/storage/trash/restore", { agent: "coder", path: "nonsense.txt" });
	assert.equal(putBack.status, 200);
	assert.deepEqual(putBack.body, { restored: "nonsense.txt" });
	assert.equal(fs.readFileSync(path.join(coderWs, "nonsense.txt"), "utf8"), "hello coder");
	const wf = await h.pine.agents.workspaceFiles("coder");
	assert.equal(wf.entries.find((e) => e.path === "nonsense.txt")?.keeps, true, "restored file is marked kept");

	// Restoring when destination already exists returns 409
	fs.writeFileSync(path.join(scoutWs, "document.md"), "fresh replacement");
	assert.equal((await req("POST", "/storage/trash/restore", { agent: "scout", path: "document.md" })).status, 409);

	// Delete one item permanently
	const del = await req("POST", "/storage/trash/delete", { agent: "coder", path: "bundle" });
	assert.equal(del.status, 200);
	assert.ok(del.body.freed > 0);
	assert.ok(!fs.existsSync(path.join(tRoot, "coder", "bundle")));

	// Rename agent moves its trash folder along with it
	await h.pine.agents.renameAgent("scout", "finder");
	assert.ok(!fs.existsSync(path.join(tRoot, "scout")));
	assert.ok(fs.existsSync(path.join(tRoot, "finder", "document.md")));
	assert.deepEqual((await req("GET", "/storage/trash")).body.items.map((i: any) => `${i.agent}/${i.path}`), ["finder/document.md"]);

	// Empty all clears remaining trash across every agent
	const emptied = await req("POST", "/storage/trash/empty", {});
	assert.equal(emptied.status, 200);
	assert.equal(emptied.body.removed, 1);
	assert.equal((await req("GET", "/storage/trash")).body.items.length, 0);

	// Removing an agent removes its trash folder as well
	aged(path.join(h.workspace("finder"), "leftover.txt"), 30, "bye");
	await toTrash(tRoot, "finder", h.workspace("finder"), [nameIn(h.workspace("finder"), "leftover.txt")], { metaFile: tMeta });
	assert.ok(fs.existsSync(path.join(tRoot, "finder", "leftover.txt")));
	await h.pine.agents.removeAgent("finder");
	assert.ok(!fs.existsSync(path.join(tRoot, "finder")));
});

test("cleanup: ephemeral sessions move to trash after ephemeralDays (default 1d), close open tabs, restore cleanly, and delete after trashDays", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main", cleanup: { ephemeralDays: 1, trashDays: 7 } },
		agents: { main: {}, watcher: {} },
	} as any);
	t.after(() => h.close());
	const req = async (method: string, url: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${url}`, {
			method,
			headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
	};

	const now = Date.now();
	const oldTs = now - 2 * 86_400_000;
	const freshTs = now - 2 * 3_600_000;

	// 1. Old standalone ephemeral session (2d old) with a child sub-agent and on-disk _tasks transcript
	const oldRoot = h.pine.tasks.insert({
		agent: "watcher",
		session: "_t1",
		kind: "event",
		prompt: "PR #42 opened: fix widget",
		status: "done",
		priority: 0,
		created: oldTs,
		started: oldTs,
		finished: oldTs + 1000,
		result: "Reviewed PR #42 and posted comment.",
		hops: 0,
		depth: 0,
		meta: { trust: "owner", label: "PR #42 opened" },
	});
	const oldSession = `_t${oldRoot.id}`;
	h.pine.tasks.update(oldRoot.id, { session: oldSession, started: oldTs, finished: oldTs + 1000, result: "Reviewed PR #42 and posted comment." });
	const oldChild = h.pine.tasks.insert({
		agent: "watcher",
		session: "_t2",
		kind: "subagent",
		prompt: "run checks",
		status: "done",
		priority: 0,
		created: oldTs + 100,
		hops: 0,
		parent: oldRoot.id,
		depth: 1,
		meta: { trust: "owner" },
	});
	h.pine.tasks.update(oldChild.id, { session: `_t${oldChild.id}`, started: oldTs + 100, finished: oldTs + 500, result: "all green" });
	const watcherTasksDir = path.join(h.pine.cfg.agents.watcher.dir, "sessions", "_tasks");
	fs.mkdirSync(path.join(watcherTasksDir, String(oldRoot.id)), { recursive: true });
	fs.writeFileSync(path.join(watcherTasksDir, String(oldRoot.id), "log.jsonl"), '{"msg":"hi"}\n');

	// 2. Fresh standalone ephemeral session (2h old) -> must NOT be trashed
	const freshRoot = h.pine.tasks.insert({
		agent: "watcher",
		session: "_t99",
		kind: "event",
		prompt: "PR #43 opened",
		status: "done",
		priority: 0,
		created: freshTs,
		started: freshTs,
		finished: freshTs + 500,
		result: "ok",
		hops: 0,
		depth: 0,
		meta: { trust: "owner" },
	});
	const freshSession = `_t${freshRoot.id}`;
	h.pine.tasks.update(freshRoot.id, { session: freshSession });

	// 3. Old pinned ephemeral session -> must NOT be trashed
	const pinnedRoot = h.pine.tasks.insert({
		agent: "watcher",
		session: "_t88",
		kind: "event",
		prompt: "Important PR",
		status: "done",
		priority: 0,
		created: oldTs,
		started: oldTs,
		finished: oldTs + 500,
		result: "kept",
		hops: 0,
		depth: 0,
		meta: { trust: "owner" },
	});
	const pinnedSession = `_t${pinnedRoot.id}`;
	h.pine.tasks.update(pinnedRoot.id, { session: pinnedSession });
	h.pine.agents.pinSession("watcher", pinnedSession, true);

	// 4. Old sub-agent belonging to a kept named conversation -> must NOT be trashed as standalone ephemeral
	const namedParent = h.pine.tasks.insert({
		agent: "watcher",
		session: "admin",
		kind: "prompt",
		prompt: "hello",
		status: "done",
		priority: 0,
		created: oldTs,
		finished: oldTs + 100,
		result: "hi",
		hops: 0,
		depth: 0,
		meta: { trust: "owner" },
	});
	const namedChild = h.pine.tasks.insert({
		agent: "watcher",
		session: "_t77",
		kind: "subagent",
		prompt: "helper",
		status: "done",
		priority: 0,
		created: oldTs,
		finished: oldTs + 50,
		result: "helped",
		hops: 0,
		parent: namedParent.id,
		depth: 1,
		meta: { trust: "owner" },
	});
	h.pine.tasks.update(namedChild.id, { session: `_t${namedChild.id}` });

	// Open the old ephemeral session in ui:tabs and watch conversation change events
	h.pine.agents.saveUiTabs([{ agent: "watcher", session: "admin" }, { agent: "watcher", session: oldSession }], 1);
	const removedEvents: Array<{ agent: string; session: string }> = [];
	h.pine.bus.subscribe("pine/conversation", (e) => {
		const p = e.payload as any;
		if (p.change === "remove") removedEvents.push({ agent: p.agent, session: p.session });
	});

	// Run tidy -> moves only oldSession (+ its child) to trash
	const res = await h.pine.agents.tidy();
	assert.equal(res.ephemeral, 1);
	assert.equal(h.pine.tasks.get(oldRoot.id), undefined, "old ephemeral root removed from tasks");
	assert.equal(h.pine.tasks.get(oldChild.id), undefined, "old ephemeral child removed from tasks");
	assert.ok(!fs.existsSync(path.join(watcherTasksDir, String(oldRoot.id))), "transcript moved out of _tasks");
	assert.ok(h.pine.tasks.get(freshRoot.id), "fresh ephemeral stays");
	assert.ok(h.pine.tasks.get(pinnedRoot.id), "pinned ephemeral stays");
	assert.ok(h.pine.tasks.get(namedChild.id), "sub-agent of kept conversation stays");
	assert.deepEqual(h.pine.agents.uiTabs().tabs, [{ agent: "watcher", session: "admin" }], "trashed ephemeral tab removed from ui:tabs");
	assert.deepEqual(removedEvents, [{ agent: "watcher", session: oldSession }], "conversation remove event emitted");

	// Trash API lists it as kind: "session", with readable session.md via /home/file
	const listed = (await req("GET", "/storage/trash")).body;
	assert.equal(listed.items.length, 1);
	const item = listed.items[0];
	assert.equal(item.agent, "watcher");
	assert.equal(item.original, oldSession);
	assert.equal(item.kind, "session");
	assert.equal(item.label, "PR #42 opened");
	assert.ok(typeof item.expires === "number" && item.expires > now, "trash item expires after trashDays");
	const md = (await req("GET", `/home/file?path=${encodeURIComponent(`${item.homePath}/session.md`)}`)).body;
	assert.ok(md.text.includes("PR #42 opened: fix widget"));
	assert.ok(md.text.includes("Reviewed PR #42 and posted comment."));

	// Restore puts tasks and transcript back, and resets restoredAt so an immediate tidy does not re-trash it
	const restored = await req("POST", "/storage/trash/restore", { agent: "watcher", path: item.path });
	assert.equal(restored.status, 200);
	assert.deepEqual(restored.body, { restored: oldSession, kind: "session" });
	assert.ok(h.pine.tasks.get(oldRoot.id), "root task restored");
	assert.ok(h.pine.tasks.get(oldChild.id), "child task restored");
	assert.ok(fs.existsSync(path.join(watcherTasksDir, String(oldRoot.id), "log.jsonl")), "transcript restored");
	assert.equal((await req("GET", "/storage/trash")).body.items.length, 0);
	assert.equal((await h.pine.agents.tidy()).ephemeral, 0, "restored session is not immediately re-trashed");

	// Age restoredAt past ephemeralDays + set trashDays = 0 -> moves to trash and empties immediately
	const restoredRow = h.pine.tasks.get(oldRoot.id)!;
	h.pine.tasks.update(oldRoot.id, { meta: { ...restoredRow.meta, restoredAt: oldTs } });
	const restoredChild = h.pine.tasks.get(oldChild.id)!;
	h.pine.tasks.update(oldChild.id, { meta: { ...restoredChild.meta, restoredAt: oldTs } });
	h.pine.cfg.cleanup.trashDays = 0;
	const purged = await h.pine.agents.tidy();
	assert.equal(purged.ephemeral, 1);
	assert.equal(purged.trash, 1, "trashDays=0 deletes the trashed ephemeral session immediately");
	assert.equal((await req("GET", "/storage/trash")).body.items.length, 0);
});

