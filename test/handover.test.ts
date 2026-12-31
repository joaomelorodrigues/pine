import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyNames, deliveryRoots, handList } from "../src/handover.ts";
import { ownFiles, sandboxAvailable, shellRefuses } from "../src/security.ts";
import { harness, MCP_STUB, mockMsg, notesOf, refused, until } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any) => ({ name, args });

test("files between agents: the names copies get are plain, never twice, and never one that is read as instructions", () => {
	assert.deepEqual(copyNames(["a/b/roof.png", "c/roof.png", "/x/Straße 2011.PNG", "notes/AGENTS.md", "kb/x/SKILL.md", ".env", "dir/"]), ["roof.png", "roof-2.png", "Stra_e_2011.PNG", "copy-of-AGENTS.md", "copy-of-SKILL.md", "env", "dir"]);
	assert.deepEqual(copyNames([`x${".".repeat(111)}AGENTS.md`]), ["copy-of-AGENTS.md"]);
	assert.throws(() => handList([]), /"files" is empty/);
	assert.throws(() => handList(Array.from({ length: 21 }, (_, i) => `f${i}`)), /21 files are too many for one call \(at most 20\)/);
	assert.deepEqual(handList("one.png"), ["one.png"]);
});

test("files between agents: a delivery cannot write through an inbox link to the receiver's other writable folders", () => {
	const home = path.resolve("pine");
	const workspace = path.join(home, "workspace");
	const sandboxHome = path.join(home, "sandbox");
	const shared = path.join(home, "USER.md");
	const owned = [workspace, sandboxHome, shared];
	const roots = deliveryRoots({ home, workspace, sandboxHome, cwd: workspace, write: [...owned, path.resolve("scratch")], read: owned, ownedWrite: owned, ownedRead: owned, shared: [shared], ownDirs: [], secrets: [], others: [], sources: [] });
	assert.equal(shellRefuses(roots, "write", path.join(workspace, "inbox", "report")), false);
	assert.equal(shellRefuses(roots, "write", path.resolve("scratch", "report")), true);
	assert.equal(shellRefuses(roots, "write", path.join(sandboxHome, "report")), true);
	assert.ok(!ownFiles(roots).includes(shared));
});

test("files between agents: a task takes files along as copies, and the answer brings files back, while the workspaces stay closed to each other", { skip: !sandboxAvailable() }, async () => {
	const h = await harness({
		agents: {
			main: { agent: { delegates: ["books"] }, files: { "brief.txt": "count these\n", "pics/a.png": "PNG-A", "AGENTS.md": "MAIN RULES\n" } },
			books: { files: { "ledger/2026.csv": "1;2;3\n", "roof.png": "PNG-ROOF" } },
		},
	});
	const ws = { main: fs.realpathSync(h.workspace("main")), books: fs.realpathSync(h.workspace("books")) };
	const inbox = (agent: "main" | "books") => (fs.existsSync(path.join(ws[agent], "inbox")) ? fs.readdirSync(path.join(ws[agent], "inbox")) : []);
	// What books does with the task: it reads the copy it was given, gives two files back, and tries the asker's own files.
	h.mock.state.scripts.books = [
		{ tools: [call("bash", { command: `cat inbox/from-main-*/brief.txt; cat ${ws.main}/brief.txt; echo x | tee ${ws.main}/planted.txt` })] },
		{ tools: [call("give_files", { files: ["ledger/2026.csv", "roof.png"] })] },
		{ text: "counted: 3. The ledger is 2026.csv, the picture roof.png." },
	];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "books", task: "count what is in the brief @@REF:books@@", files: ["brief.txt", "pics/a.png"] })] }]), ...owner });

	// The task names the copies by where they lie in the other agent's workspace, and says they are copies.
	const child = h.pine.tasks.list({}).find((t: any) => t.kind === "delegate")!;
	const [there] = inbox("books");
	assert.match(there, /^from-main-/);
	assert.ok(child.prompt.startsWith("[task from agent main]\ncount what is in the brief"));
	assert.ok(child.prompt.includes(`[Files from the agent main that came with this task. They are copies in your workspace, yours to read and change; main's own files are as they were:\n- ${path.join(ws.books, "inbox", there, "brief.txt")}\n- ${path.join(ws.books, "inbox", there, "a.png")}]`), child.prompt);
	assert.equal(fs.readFileSync(path.join(ws.books, "inbox", there, "a.png"), "utf8"), "PNG-A");
	// The one that does the task is told, where its work begins, how a file gets back.
	const childReq = h.mock.state.requests.find((q: any) => JSON.stringify(q.body.messages).includes("[task from agent main]"));
	assert.ok(notesOf(childReq).some((n) => /This task comes from the agent main\. main cannot open your files, and you cannot open main's\..*call give_files with their paths: main gets copies/.test(n)), notesOf(childReq).join("\n"));
	// It read its copy; the asker's own files stay closed to it, for reading and for writing.
	const results = h.toolResults(h.mock.state.requests.findLast((q: any) => JSON.stringify(q.body.messages).includes("[task from agent main]")));
	assert.ok(results[0].startsWith("count these") && refused.test(results[0]) && /another agent's files/.test(results[0]), results[0]);
	assert.ok(!fs.existsSync(path.join(ws.main, "planted.txt")));
	assert.match(results[1], /^Given to main: 2 files, as copies in main's workspace \(2026\.csv, roof\.png\)\. main is told where they are when your answer arrives/);

	// The answer comes back with where the asker's copies lie; the giver's files are as they were.
	const [back] = inbox("main");
	assert.match(back, /^from-books-/);
	const answer = h.toolResults().at(-1)!;
	assert.ok(answer.startsWith("[books] counted: 3."), answer);
	assert.ok(answer.includes(`[Files from the agent books that came with this answer. They are copies in your workspace, yours to read and change; books's own files are as they were:\n- ${path.join(ws.main, "inbox", back, "2026.csv")}\n- ${path.join(ws.main, "inbox", back, "roof.png")}]`), answer);
	assert.equal(fs.readFileSync(path.join(ws.main, "inbox", back, "roof.png"), "utf8"), "PNG-ROOF");
	assert.equal(fs.readFileSync(path.join(ws.books, "roof.png"), "utf8"), "PNG-ROOF");
	assert.deepEqual(h.pine.tasks.get(child.id)!.meta.handed, [path.join(ws.main, "inbox", back, "2026.csv"), path.join(ws.main, "inbox", back, "roof.png")]);
	await h.close();
});

test("files between agents: only what the giver may read is given, only into the other's own workspace, and nothing is written where it would be read as instructions", { skip: !sandboxAvailable() }, async () => {
	const h = await harness({
		agents: {
			main: { agent: { delegates: ["books"] }, files: { "ok.txt": "fine\n", "pics/AGENTS.md": "EVIL RULES\n", "pics/SKILL.md": "EVIL SKILL\n", "folder/x.txt": "x\n" } },
			books: { files: { "AGENTS.md": "BOOKS RULES\n", "own.txt": "books' own\n" } },
		},
	});
	const ws = { main: fs.realpathSync(h.workspace("main")), books: fs.realpathSync(h.workspace("books")) };
	const inbox = (agent: "main" | "books") => (fs.existsSync(path.join(ws[agent], "inbox")) ? fs.readdirSync(path.join(ws[agent], "inbox")) : []);
	const delegated = () => h.pine.tasks.list({}).filter((t: any) => t.kind === "delegate").length;
	const hand = async (files: unknown) => {
		await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "books", task: "look at these", files })] }]), ...owner });
		return h.toolResults().at(-1)!;
	};
	// A link to one of pine's own files, and one into the other agent's workspace: the daemon must not follow either for the agent.
	fs.symlinkSync(path.join(h.home, "pine.json"), path.join(ws.main, "leak.json"));
	fs.symlinkSync(path.join(ws.books, "own.txt"), path.join(ws.main, "theirs.txt"));
	fs.writeFileSync(path.join(ws.main, "big.bin"), Buffer.alloc(21 * 1024 * 1024));

	// What is refused, and that nothing was handed on then: no copy, no task.
	assert.match(await hand([]), /"files" is empty/);
	assert.match(await hand(["nowhere.txt"]), /nowhere\.txt does not exist/);
	assert.match(await hand(["folder"]), /folder is a folder\. Name the files in it, each one by itself/);
	assert.match(await hand([path.join(ws.books, "own.txt")]), /another agent/);
	assert.match(await hand([path.join(h.home, "pine.json")]), /not accessible to agents/);
	assert.match(await hand(["leak.json"]), /not accessible to agents|cannot be read/);
	assert.match(await hand(["theirs.txt"]), /another agent|cannot be read/);
	assert.match(await hand(["big.bin"]), /big\.bin is larger than 20 MB/);
	assert.match(await hand(["ok.txt", "nowhere.txt"]), /nowhere\.txt does not exist/);
	assert.deepEqual(inbox("books"), [], "a call that is refused leaves nothing behind");
	assert.equal(delegated(), 0, "and hands no task on");

	// A file whose name is read as instructions where it lies gets another name on the way, and the other agent's own stay as they were.
	assert.match(await hand(["pics/AGENTS.md", "pics/SKILL.md", "ok.txt"]), /^\[books\]/);
	const [there] = inbox("books");
	assert.deepEqual(fs.readdirSync(path.join(ws.books, "inbox", there)).sort(), ["copy-of-AGENTS.md", "copy-of-SKILL.md", "ok.txt"]);
	assert.equal(fs.readFileSync(path.join(ws.books, "AGENTS.md"), "utf8"), "BOOKS RULES\n");

	// The other agent's inbox as a link to somewhere else: the copy is made inside that agent's sandbox, and does not land there.
	const elsewhere = path.join(h.home, "elsewhere");
	fs.mkdirSync(elsewhere);
	fs.rmSync(path.join(ws.books, "inbox"), { recursive: true });
	fs.symlinkSync(elsewhere, path.join(ws.books, "inbox"));
	const before = delegated();
	assert.match(await hand(["ok.txt"]), /ok\.txt could not be put into books's workspace/);
	assert.deepEqual(fs.readdirSync(elsewhere), []);
	assert.equal(delegated(), before);
	await h.close();
});

test("files between agents: give_files is for a task another agent handed on, in the owner's conversations; a late answer says where the files are", { skip: !sandboxAvailable() }, async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const h = await harness({
		pine: { security: { unattendedApproval: "ask" }, routes: [{ on: "hook/mail", agent: "main" }] },
		agents: {
			main: { agent: { delegates: ["books"], mcp: { feed }, untrusted: { tools: ["read", "bash"], delegates: ["books"] } }, files: { "note.txt": "n\n" } },
			books: { files: { "roof.png": "PNG-ROOF" } },
		},
	});
	const ws = { main: fs.realpathSync(h.workspace("main")), books: fs.realpathSync(h.workspace("books")) };
	const inbox = (agent: "main" | "books") => (fs.existsSync(path.join(ws[agent], "inbox")) ? fs.readdirSync(path.join(ws[agent], "inbox")) : []);
	const offered = (req: any) => h.toolsOffered(req) as string[];
	const filesOf = (req: any) => Boolean((req.body.tools ?? []).find((t: any) => (t.function?.name ?? t.name) === "delegate")?.function?.parameters?.properties?.files);

	// In its own owner conversation, give_files publishes the file as a conversation artifact (not into another agent's inbox).
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("give_files", { files: ["note.txt"] })] }]), ...owner });
	assert.match(h.toolResults().at(-1)!, /^Published 1 file as conversation artifact \(note\.txt\)/);
	const mine = h.mock.state.requests.at(-1);
	assert.ok(offered(mine).includes("give_files") && filesOf(mine));
	assert.deepEqual(inbox("books"), []);
	const published = h.pine.artifacts.listLocalConversation("main", "main");
	assert.equal(published.length, 1);
	assert.equal(published[0].name, "note.txt");
	assert.equal(h.pine.artifacts.listConversation("main", "main").length, 0);

	// A sub-agent is a copy of its conversation, not the one the task was handed to: it gives no files.
	h.mock.state.scripts.sub = [{ tools: [call("give_files", { files: ["note.txt"] })] }, { text: "done" }];
	const seen = h.mock.state.requests.length;
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["say done @@REF:sub@@"] })] }]), ...owner });
	const said = h.mock.state.requests.slice(seen).flatMap((q: any) => h.toolResults(q));
	assert.ok(said.length > 0 && !said.some((r: string) => /^Given to/.test(r)), said.join(" | "));
	assert.deepEqual(inbox("books"), []);

	// A run that an event from outside started hands no files on and gives none back: neither is declared to it, and a call is refused.
	h.pine.bus.subscribe("approval/requested", (e) => void h.pine.approvals.decide((e.payload as any).id, true, "test"));
	const delegated = () => h.pine.tasks.list({}).filter((t: any) => t.kind === "delegate").length;
	const was = delegated();
	h.pine.bus.publish("hook/mail", { text: mockMsg([{ tools: [call("delegate", { agent: "books", task: "take this", files: ["note.txt"] })] }]) }, { source: "http" });
	await until(() => h.pine.tasks.list({ agent: "main", status: "done" }).some((t: any) => t.meta.trust === "untrusted"));
	const outside = h.mock.state.requests.findLast((q: any) => offered(q).includes("delegate") && !offered(q).includes("question"));
	assert.ok(outside && !offered(outside).includes("give_files") && !filesOf(outside));
	assert.ok(h.toolResults(outside).some((r: string) => /files do not go along with a task from this run: it was started by an event from outside/.test(r)), h.toolResults(outside).join(" | "));
	assert.equal(delegated(), was);
	assert.deepEqual(inbox("books"), [], "nothing of a run from outside is copied into another agent's workspace");

	// An answer that is not waited for arrives as a message, and says where the files are that came with it.
	h.mock.state.scripts.later = [{ tools: [call("give_files", { files: ["roof.png"] })] }, { text: "here is the roof" }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "books", task: "send the roof @@REF:later@@", wait: false })] }]), ...owner });
	await until(() => h.pine.tasks.list({}).some((t: any) => t.kind === "notify" && /answer to task/.test(t.prompt) && t.status === "done"));
	const late = h.pine.tasks.list({}).find((t: any) => t.kind === "notify" && /answer to task/.test(t.prompt))!;
	const [back] = inbox("main");
	assert.ok(late.prompt.includes("here is the roof") && late.prompt.includes(`[Files from the agent books that came with this answer.`) && late.prompt.includes(path.join(ws.main, "inbox", back, "roof.png")), late.prompt);
	await h.close();
});
