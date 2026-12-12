import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sandboxAvailable } from "../src/security.ts";
import { branches, Conflict, finish, gitRights, inRepo, inspect, listed, make, merge, remove, status, summarizeWorktree, update, validateBaseRef, wasMerged, worktreeName } from "../src/worktrees.ts";
import { branchBase, changes, diffOf, gitBrief, parsePorcelainV2, parseShortStat, worktreeDiffStat } from "../src/workspace-view.ts";
import { harness, mockMsg, refused } from "./support/harness.ts";

// Everything pine does to a repository it does through git in its helper sandbox, so it needs one.
const boxed = { skip: !sandboxAvailable() };

/** A repository somewhere in the account, as the owner would open one for a conversation. */
export function repository(t: { after(fn: () => void): void }): { dir: string; git: (...args: string[]) => string } {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-worktree-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }).toString();
	fs.mkdirSync(path.join(dir, "src"));
	fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
	fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const answer = 41;\n");
	fs.writeFileSync(path.join(dir, ".gitignore"), ".env\nnode_modules/\n");
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "first");
	return { dir, git };
}

const commitIn = (dir: string, message: string) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qam", message], { stdio: "pipe" });

test("worktrees: cleanup needs a verified merge of the checked-out tip", () => {
	const w = { branch: "pine/topic" };
	const tip = "a".repeat(40);
	const checkout = `# branch.oid ${tip}\0# branch.head ${w.branch}\0`;
	const state = { tip, checkout, mergeable: true, ahead: 0 };
	assert.equal(summarizeWorktree(w, state).merged, true);
	assert.equal(summarizeWorktree(w, { ...state, ahead: undefined }).merged, false);
	assert.equal(summarizeWorktree(w, { ...state, checkout: checkout.replace(w.branch, "(detached)") }).merged, false);
	assert.equal(summarizeWorktree(w, { ...state, tip: "b".repeat(40) }).merged, false);
});

test("worktrees: names are what git takes for a branch and a folder", () => {
	assert.equal(worktreeName("Fix the login!"), "Fix-the-login");
	assert.equal(worktreeName("../../etc"), "etc");
	assert.equal(worktreeName("a..b.lock"), "a.b");
	assert.equal(worktreeName("   "), "work");
});

test("worktrees: inRepo tells a git repository and its subfolders apart from a plain folder", (t) => {
	const { dir } = repository(t);
	const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-plain-")));
	t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
	assert.equal(inRepo(dir), true);
	assert.equal(inRepo(path.join(dir, "src")), true);
	assert.equal(inRepo(plain), false);
});

test("worktrees: one is made beside the repository's .git, on its own branch, hidden from git, with the ignored files it lists", boxed, async (t) => {
	const { dir, git } = repository(t);
	fs.writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
	fs.mkdirSync(path.join(dir, "node_modules", "x"), { recursive: true });
	fs.writeFileSync(path.join(dir, "node_modules", "x", "i.js"), "1");
	fs.writeFileSync(path.join(dir, ".worktreeinclude"), ".env\na.txt\nnode_modules/\n");
	fs.symlinkSync("/etc/hosts", path.join(dir, "hosts.env"));
	fs.appendFileSync(path.join(dir, ".gitignore"), "hosts.env\n");
	fs.writeFileSync(path.join(dir, ".worktreeinclude"), ".env\na.txt\nhosts.env\n");

	const w = await make({ folder: path.join(dir, "src"), name: "fix login", kind: "conversation" });
	assert.equal(w.path, path.join(dir, ".pine", "worktrees", "fix-login"));
	assert.equal(w.branch, "pine/fix-login");
	assert.equal(w.base, "main");
	assert.equal(w.sub, "src");
	assert.equal(w.common, path.join(dir, ".git"));
	assert.equal(fs.readFileSync(path.join(w.path, "src", "app.ts"), "utf8"), "export const answer = 41;\n");
	assert.deepEqual(w.copied, [".env"], "an ignored file it lists, not a tracked one, and not a link");
	assert.equal(fs.readFileSync(path.join(w.path, ".env"), "utf8"), "SECRET=1\n");
	assert.doesNotMatch(git("status", "--porcelain", "--untracked-files=all"), /\.pine/, "the main checkout does not see .pine");
	assert.match(git("worktree", "list", "--porcelain"), /locked pine/);
	assert.deepEqual((await listed(dir)).map((l) => l.branch), ["pine/fix-login"]);

	// A second one of the same name gets one of its own; one made from inside a worktree goes beside it.
	const w2 = await make({ folder: w.path, name: "fix login", kind: "task" });
	assert.equal(w2.branch, "pine/fix-login-2");
	assert.equal(w2.base, "pine/fix-login");
	assert.equal(w2.repo, dir);
	await assert.rejects(inspect(os.tmpdir()), /not in a git repository/);
});

test("worktrees: merged as a fast-forward, a merge commit or a squash; a conflict changes nothing", boxed, async (t) => {
	const { dir, git } = repository(t);
	const w = await make({ folder: dir, name: "one", kind: "conversation" });
	assert.equal((await status(w)).ahead, 0);
	await assert.rejects(merge(w, "merge"), /nothing to merge/);

	fs.writeFileSync(path.join(w.path, "a.txt"), "one\nTWO\nthree\n");
	assert.equal((await status(w)).dirty, 1);
	await assert.rejects(merge(w, "merge"), /not committed/);
	commitIn(w.path, "two");
	const s = await status(w);
	assert.deepEqual([s.ahead, s.behind, s.merged, s.dirty], [1, 0, false, 0]);

	const ff = await merge(w, "merge");
	assert.equal(ff.how, "ff");
	assert.equal(ff.updated, dir);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "one\nTWO\nthree\n", "the main checkout's files moved with main");
	assert.equal((await status(w)).merged, true);

	// main moves on meanwhile: a merge commit, then a squash.
	fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const answer = 42;\n");
	commitIn(dir, "main moves");
	fs.writeFileSync(path.join(w.path, "a.txt"), "ONE\nTWO\nthree\n");
	commitIn(w.path, "one");
	const m = await merge(w, "merge");
	assert.equal(m.how, "merge");
	assert.equal(git("log", "-1", "--format=%P").trim().split(" ").length, 2);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "ONE\nTWO\nthree\n");

	fs.writeFileSync(path.join(w.path, "a.txt"), "ONE\nTWO\nTHREE\n");
	commitIn(w.path, "three");
	const sq = await merge(w, "squash");
	assert.equal(sq.how, "squash");
	assert.equal(git("log", "-1", "--format=%P").trim().split(" ").length, 1);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "ONE\nTWO\nTHREE\n");
	w.squashed = (await status(w)).head;
	assert.equal((await status(w)).merged, true);

	// Both change the same line: refused, and neither main nor its files nor the worktree changed.
	fs.writeFileSync(path.join(dir, "a.txt"), "ONE\nTWO\nmain\n");
	commitIn(dir, "main three");
	fs.writeFileSync(path.join(w.path, "a.txt"), "ONE\nTWO\nwork\n");
	commitIn(w.path, "work three");
	const before = git("rev-parse", "main");
	const err = await merge(w, "merge").catch((e) => e);
	assert.ok(err instanceof Conflict, String(err));
	assert.deepEqual(err.files, ["a.txt"]);
	assert.equal(git("rev-parse", "main"), before);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "ONE\nTWO\nmain\n");

	// Updating the worktree from main: a conflict is left to nobody, the worktree stays as it was.
	const u = await update(w);
	assert.deepEqual(u, { conflicts: ["a.txt"] });
	assert.equal(fs.readFileSync(path.join(w.path, "a.txt"), "utf8"), "ONE\nTWO\nwork\n");
	assert.equal(execFileSync("git", ["-C", w.path, "status", "--porcelain"]).toString(), "");
});

test("worktrees: a merge stops where it would overwrite a change in the main checkout", boxed, async (t) => {
	const { dir, git } = repository(t);
	const w = await make({ folder: dir, name: "x", kind: "conversation" });
	fs.writeFileSync(path.join(w.path, "a.txt"), "changed\n");
	commitIn(w.path, "x");
	fs.writeFileSync(path.join(dir, "a.txt"), "mine, not committed\n");
	const before = git("rev-parse", "main");
	await assert.rejects(merge(w, "merge"), /checked out in .*\n[\s\S]*Nothing was changed/);
	assert.equal(git("rev-parse", "main"), before);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "mine, not committed\n");

	// Not checked out anywhere: only its ref moves.
	git("checkout", "-q", "-b", "elsewhere");
	fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
	const r = await merge(w, "merge");
	assert.equal(r.updated, undefined);
	assert.equal(git("rev-parse", "main"), git("rev-parse", "pine/x"));
});

test("worktrees: filters, merge drivers and hooks the repository names never run in pine's git calls", boxed, async (t) => {
	const { dir, git } = repository(t);
	const ran = path.join(dir, "..", `${path.basename(dir)}-ran`);
	t.after(() => fs.rmSync(ran, { force: true }));
	fs.writeFileSync(path.join(dir, ".gitattributes"), "*.txt filter=evil merge=evil\n");
	git("add", ".gitattributes");
	git("commit", "-q", "-m", "attributes");
	git("config", "filter.evil.process", `sh -c 'touch ${ran}; exit 1'`);
	git("config", "filter.evil.smudge", `sh -c 'touch ${ran}; cat'`);
	git("config", "filter.evil.clean", `sh -c 'touch ${ran}; cat'`);
	git("config", "filter.evil.required", "true");
	git("config", "merge.evil.driver", `sh -c 'touch ${ran}; exit 0'`);
	fs.mkdirSync(path.join(dir, ".git", "hooks"), { recursive: true });
	for (const hook of ["post-checkout", "post-merge", "pre-commit", "post-commit"]) fs.writeFileSync(path.join(dir, ".git", "hooks", hook), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });

	const w = await make({ folder: dir, name: "x", kind: "task" });
	fs.writeFileSync(path.join(w.path, "a.txt"), "x\n");
	fs.writeFileSync(path.join(dir, "src", "app.ts"), "moved\n");
	execFileSync("git", ["-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "filter.evil.process=", "-c", "filter.evil.required=false", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "main moves"], { stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
	const done = await finish(w, "a task");
	assert.equal(done.commits, 1);
	assert.equal(done.branch, "pine/x");
	assert.ok(!fs.existsSync(w.path), "the folder is gone, the branch stays");
	assert.ok(!fs.existsSync(ran), "nothing the repository named was run");
});

test("worktrees: a task that changed nothing leaves nothing; removing one takes its branch unless it is kept", boxed, async (t) => {
	const { dir, git } = repository(t);
	const w = await make({ folder: dir, name: "idle", kind: "task" });
	assert.deepEqual(await finish(w, "nothing"), { branch: undefined, commits: 0, files: [] });
	assert.equal(git("branch", "--list", "pine/*").trim(), "");
	assert.deepEqual(await listed(dir), []);

	const k = await make({ folder: dir, name: "kept", kind: "conversation" });
	fs.writeFileSync(path.join(k.path, "new.txt"), "x");
	await remove(k, { keepBranch: true });
	assert.ok(!fs.existsSync(k.path));
	assert.match(git("branch", "--list", "pine/*"), /pine\/kept/);
	const g = await make({ folder: dir, name: "gone", kind: "conversation" });
	await remove(g);
	assert.doesNotMatch(git("branch", "--list", "pine/*"), /pine\/gone/);
});

const call = (name: string, args: any) => ({ name, args });
const bash = (command: string) => call("bash", { command });
/** git as an agent runs it in its shell: its home is its own, so the name and address are given. */
const agentGit = "git -c user.name=agent -c user.email=agent@example.com -c commit.gpgsign=false";

test("worktrees: a conversation in one commits on its branch and reaches nothing else of the repository; one in the main checkout cannot write it", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	const run = (session: string, steps: any[]) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), session, trust: "owner" });
	await h.pine.agents.setFolder("main", "fix", path.join(dir, "src"));
	await assert.rejects(h.pine.agents.makeWorktree("main", "nothing"), /has no folder/);
	const made = await h.pine.agents.makeWorktree("main", "fix");
	assert.equal(made.branch, "pine/fix");
	assert.equal(made.folder, path.join(dir, ".pine", "worktrees", "fix", "src"), "the folder it had, in the worktree");
	assert.equal(h.pine.agents.folderOf("main", "fix"), made.folder);
	assert.deepEqual(h.pine.agents.conversations("main").find((c) => c.session === "fix"), undefined, "nothing said yet");
	await assert.rejects(h.pine.agents.makeWorktree("main", "fix"), /works in the worktree pine\/fix already/);
	await assert.rejects(h.pine.agents.setFolder("main", "fix", dir), /works in the worktree pine\/fix/);

	// Its git works: a commit lands on its branch, and nowhere else.
	await run("fix", [{ tools: [bash(`pwd; echo 42 > app.ts && ${agentGit} commit -qam "answer" && git log --oneline -1`)] }]);
	assert.match(h.toolResults().at(-1)!, /answer/, h.toolResults().at(-1)!);
	assert.match(git("log", "-1", "--format=%s", "pine/fix"), /answer/);
	assert.match(git("log", "-1", "--format=%s", "main"), /first/);

	// What is not its own: the main checkout, the repository's configuration and hooks, another
	// branch, its own pointer to the git folder.
	// Writing a repository's configuration is a critical action and is put to the owner: here the
	// owner says yes, and what keeps it out is the sandbox.
	h.pine.bus.subscribe("approval/requested", (e) => void h.pine.approvals.decide((e.payload as any).id, true, "test"));
	const before = { main: git("rev-parse", "main"), config: fs.readFileSync(path.join(dir, ".git", "config"), "utf8"), pointer: fs.readFileSync(path.join(made.path, ".git"), "utf8") };
	await run("fix", [
		{
			tools: [
				bash(`echo x > ${dir}/a.txt`),
				bash(`echo "[core]" | tee -a ${dir}/.git/config`),
				bash(`mkdir -p ${dir}/.git/hooks; echo x > ${dir}/.git/hooks/post-checkout`),
				bash("git update-ref refs/heads/main HEAD"),
				bash(`echo "gitdir: /tmp" > ${made.path}/.git`),
				call("write", { path: path.join(made.path, ".git"), content: "gitdir: /tmp\n" }),
			],
		},
	]);
	const out = h.toolResults().slice(-6);
	for (const [i, o] of out.entries()) assert.match(o, i === 5 ? /tells git where this worktree's repository is/ : refused, `${i}: ${o}`);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "one\ntwo\nthree\n");
	assert.equal(fs.readFileSync(path.join(dir, ".git", "config"), "utf8"), before.config);
	assert.ok(!fs.existsSync(path.join(dir, ".git", "hooks", "post-checkout")));
	assert.equal(git("rev-parse", "main"), before.main);
	assert.equal(fs.readFileSync(path.join(made.path, ".git"), "utf8"), before.pointer);

	// A conversation in the main checkout writes there, and not into the worktree.
	await h.pine.agents.setFolder("main", "top", dir);
	await run("top", [{ tools: [bash(`echo top > top.txt; echo x > .pine/worktrees/fix/src/app.ts`), call("write", { path: ".pine/worktrees/fix/new.txt", content: "x" })] }]);
	assert.equal(fs.readFileSync(path.join(dir, "top.txt"), "utf8"), "top\n");
	assert.match(h.toolResults().at(-2)!, refused);
	assert.match(h.toolResults().at(-1)!, /worktree of another conversation/);
	assert.equal(fs.readFileSync(path.join(made.path, "src", "app.ts"), "utf8"), "42\n");
	assert.ok(!fs.existsSync(path.join(made.path, "new.txt")));
});

test("worktrees: the owner merges one into main, renaming keeps it, and a removed conversation leaves it only when it holds work", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	const run = (session: string, steps: any[]) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), session, trust: "owner" });
	await h.pine.agents.setFolder("main", "a", dir);
	const w = await h.pine.agents.makeWorktree("main", "a", { name: "first try" });
	assert.equal(w.branch, "pine/first-try");
	await run("a", [{ tools: [bash(`echo NEW > a.txt && ${agentGit} commit -qam work`)] }]);
	const s = await h.pine.agents.worktreeStatus("main", "a");
	assert.deepEqual([s?.ahead, s?.behind, s?.dirty, s?.merged], [1, 0, 0, false]);
	assert.deepEqual(h.pine.agents.conversations("main").find((c) => c.session === "a")?.worktree, { branch: "pine/first-try", base: "main", path: w.path, repo: dir });

	// Renamed, it keeps it; merged, main has the work; listed with the conversation.
	await h.pine.agents.renameSession("main", "a", "b");
	assert.equal(h.pine.agents.worktreeOf("main", "b")?.branch, "pine/first-try");
	const m = await h.pine.agents.mergeWorktree("main", "b");
	assert.equal(m.how, "ff");
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "NEW\n");
	assert.deepEqual((await h.pine.agents.listWorktrees()).map((l) => [l.session, l.branch, l.orphan]), [["b", "pine/first-try", undefined]]);

	// Removed with the conversation once everything of it is merged.
	assert.equal((await h.pine.agents.removeSession("main", "b")).worktree, undefined);
	assert.ok(!fs.existsSync(w.path));
	assert.equal(git("branch", "--list", "pine/*").trim(), "");

	// One with work in it stays where it is, and is listed as nobody's.
	await h.pine.agents.setFolder("main", "c", dir);
	const c = await h.pine.agents.makeWorktree("main", "c");
	await run("c", [{ tools: [bash("echo half > half.txt")] }]);
	assert.equal((await h.pine.agents.removeSession("main", "c")).worktree, c.path);
	assert.ok(fs.existsSync(path.join(c.path, "half.txt")));
	assert.deepEqual((await h.pine.agents.listWorktrees()).map((l) => [l.branch, l.orphan]), [["pine/c", true]]);

	// Discarded: gone with its branch, and the conversation works in the folder it came from again.
	await h.pine.agents.setFolder("main", "d", path.join(dir, "src"));
	await h.pine.agents.makeWorktree("main", "d");
	assert.deepEqual(await h.pine.agents.discardWorktree("main", "d"), { folder: path.join(dir, "src") });
	assert.equal(h.pine.agents.worktreeOf("main", "d"), undefined);
	assert.doesNotMatch(git("branch", "--list", "pine/*"), /pine\/d\b/);
});

test("worktrees: moving a conversation into a worktree and back keeps its history", boxed, async (t) => {
	const { dir } = repository(t);
	fs.writeFileSync(path.join(dir, "AGENTS.md"), "REPO-RULES\n");
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	const seen = () => JSON.stringify(h.mock.state.requests.at(-1).body.messages);

	await h.pine.agents.setFolder("main", "s", dir);
	await h.pine.agents.run({ agent: "main", prompt: `QUESTION-BEFORE-WORKTREE ${mockMsg([{ text: "SUGGESTED-FIX" }])}`, session: "s", trust: "owner" });

	const made = await h.pine.agents.makeWorktree("main", "s");
	await h.pine.agents.run({ agent: "main", prompt: `let's do it ${mockMsg([{ tools: [bash("pwd")] }, { text: "done" }])}`, session: "s", trust: "owner" });
	assert.match(seen(), /QUESTION-BEFORE-WORKTREE/, "keeps the earlier question after moving into a worktree");
	assert.match(seen(), /SUGGESTED-FIX/, "keeps the earlier answer after moving into a worktree");
	assert.ok(h.toolResults().at(-1)!.includes(made.path), `tools run in the worktree: ${h.toolResults().at(-1)}`);
	const sessionFiles = fs.readdirSync(path.join(h.pine.cfg.agents.main.dir, "sessions", "s")).filter((f) => f.endsWith(".jsonl"));
	assert.equal(sessionFiles.length, 1, "continues the same session file instead of creating a fresh one");

	await h.pine.agents.discardWorktree("main", "s");
	await h.pine.agents.run({ agent: "main", prompt: `BACK-IN-REPO ${mockMsg([{ tools: [bash("pwd")] }, { text: "back" }])}`, session: "s", trust: "owner" });
	assert.match(seen(), /QUESTION-BEFORE-WORKTREE/, "still keeps earlier history after discarding the worktree");
	assert.match(seen(), /let's do it/, "keeps worktree-turn history after discarding the worktree");
	assert.ok(h.toolResults().at(-1)!.includes(dir) && !h.toolResults().at(-1)!.includes(made.path), `tools run back in the repo: ${h.toolResults().at(-1)}`);
});

test("worktrees: a conversation is branched into a worktree of its own", boxed, async (t) => {
	const { dir } = repository(t);
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "s", dir);
	await h.pine.agents.run({ agent: "main", prompt: `start ${mockMsg([{ text: "ok" }])}`, session: "s", trust: "owner" });
	const b = await h.pine.agents.branchSession("main", "s", undefined, undefined, { worktree: true });
	assert.equal(b.session, "s-branch");
	assert.equal(b.worktree?.branch, "pine/s-branch");
	assert.equal(h.pine.agents.folderOf("main", "s-branch"), b.worktree!.path);
	assert.equal(h.pine.agents.folderOf("main", "s"), dir, "the original stays where it was");

	await h.pine.agents.run({ agent: "main", prompt: `continue-branch ${mockMsg([{ tools: [bash("pwd")] }, { text: "branched-done" }])}`, session: b.session, trust: "owner" });
	const seen = JSON.stringify(h.mock.state.requests.at(-1).body.messages);
	assert.match(seen, /start/, "branched worktree conversation keeps history from before the branch");
	assert.match(seen, /ok/, "branched worktree conversation keeps earlier answers");
	assert.ok(h.toolResults().at(-1)!.includes(b.worktree!.path), `branched worktree runs in its worktree: ${h.toolResults().at(-1)}`);
});

test("worktrees: .worktreeinclude links ignored directories read-only with clean git status, and finish() skips untracked symlinks and folds detached HEAD", boxed, async (t) => {
	const { dir, git } = repository(t);
	fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
	fs.writeFileSync(path.join(dir, "node_modules", "pkg", "index.js"), "export const v = 7;\n");
	fs.writeFileSync(path.join(dir, ".env"), "KEY=1\n");
	// Also a symlink pointing outside the repo that must never be linked.
	fs.symlinkSync("/etc", path.join(dir, "outside_link"));
	fs.appendFileSync(path.join(dir, ".gitignore"), "outside_link\n");
	fs.writeFileSync(path.join(dir, ".worktreeinclude"), ".env\nnode_modules/\noutside_link/\n");

	const w = await make({ folder: dir, name: "linked-deps", kind: "task" });
	assert.deepEqual(w.copied, [".env"]);
	assert.deepEqual(w.linked, ["node_modules"]);
	assert.ok(fs.lstatSync(path.join(w.path, "node_modules")).isSymbolicLink(), "node_modules is symlinked into the worktree");
	assert.equal(fs.readFileSync(path.join(w.path, "node_modules", "pkg", "index.js"), "utf8"), "export const v = 7;\n");
	assert.ok(!fs.existsSync(path.join(w.path, "outside_link")), "a symlink directory is never followed or linked");
	// Even though .gitignore uses `node_modules/` (trailing slash), git status in the worktree stays clean.
	assert.equal((await status(w)).dirty, 0, "linked ignored dir does not dirty git status");
	const rights = gitRights(w);
	assert.ok(rights.read.includes(path.join(dir, "node_modules")), "linked dir is granted read access in sandbox");
	assert.ok(!rights.write.includes(path.join(dir, "node_modules")), "linked dir is never writable in sandbox");

	// In safe mode, a sandboxed run inside the worktree can read the linked dir but cannot write into it.
	const h = await harness({ agents: { main: { agent: { mode: "safe" } } } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "s", dir);
	await h.pine.agents.openTaskWorktree({ agent: "main", session: "s" }, dir, "ro-check");
	h.mock.state.scripts.ro = [
		{ tools: [bash("cat node_modules/pkg/index.js > ro-result.txt && (touch node_modules/pkg/pwn 2>/dev/null && echo WROTE || echo DENIED) >> ro-result.txt")] },
		{ text: "checked" },
	];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["@@REF:ro@@"], worktree: "ro-check" })] }]), session: "s", trust: "owner" });
	const roOut = fs.readFileSync(path.join(dir, ".pine", "worktrees", "ro-check", "ro-result.txt"), "utf8");
	assert.ok(!fs.existsSync(path.join(dir, "node_modules", "pkg", "pwn")), `sandbox blocked writing into linked node_modules (${roOut})`);
	assert.match(roOut, /export const v = 7;/, "sandbox allowed reading linked node_modules");
	assert.match(roOut, /DENIED/, "sandbox denied writing into linked node_modules");
	await h.pine.agents.dropTaskWorktree({ agent: "main", session: "s" }, "ro-check");

	// finish() never auto-stages untracked symlinks (even if not gitignored) and preserves detached HEAD commits.
	fs.symlinkSync(path.join(dir, "node_modules"), path.join(w.path, "manual_link"));
	fs.writeFileSync(path.join(w.path, "real.txt"), "keep me\n");
	const f = await finish(w, "fold check");
	assert.equal(f.branch, "pine/linked-deps");
	assert.equal(git("show", "pine/linked-deps:real.txt"), "keep me\n");
	assert.doesNotMatch(git("ls-tree", "-r", "--name-only", "pine/linked-deps"), /manual_link/, "untracked symlink is never committed");

	// Detached HEAD commit is preserved onto w.branch when folded.
	const wDet = await make({ folder: dir, name: "detached-fold", kind: "task" });
	execFileSync("git", ["-C", wDet.path, "checkout", "--detach", "-q", "HEAD"], { stdio: "pipe" });
	fs.writeFileSync(path.join(wDet.path, "det.txt"), "detached\n");
	execFileSync("git", ["-C", wDet.path, "add", "det.txt"], { stdio: "pipe" });
	commitIn(wDet.path, "detached commit");
	const fd = await finish(wDet, "fold detached");
	assert.equal(fd.branch, "pine/detached-fold");
	assert.equal(git("show", "pine/detached-fold:det.txt"), "detached\n");
});

test("worktrees: sub-agents with worktree:true stay open without auto-commit, can be re-entered, merged, or removed", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "w", dir);
	h.mock.state.scripts.one = [{ tools: [bash("pwd; echo ONE > a.txt")] }, { text: "one done" }];
	h.mock.state.scripts.two = [{ tools: [bash("echo TWO > a.txt; echo new > two.txt")] }, { text: "two done" }];
	h.mock.state.scripts.idle = [{ tools: [bash("cat a.txt")] }, { text: "looked" }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["@@REF:one@@", "@@REF:two@@", "@@REF:idle@@"], worktree: true })] }]), session: "w", trust: "owner" });
	const said = h.toolResults().at(-1)!;
	assert.match(said, /Sub-task 1: done[\s\S]*Worktree "w-sub" \(branch pine\/w-sub[\s\S]*stays open: 1 uncommitted file \(a\.txt\)/, said);
	assert.match(said, /Sub-task 2: done[\s\S]*Worktree "w-sub-2" \(branch pine\/w-sub-2[\s\S]*stays open: 2 uncommitted files \(a\.txt, two\.txt\)/, said);
	assert.match(said, /Sub-task 3: done[\s\S]*changed no file in the worktree \(worktree removed\)/, said);
	assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "one\ntwo\nthree\n", "the conversation's folder is as it was");
	// No synthetic auto-commits on the branches; folders stay on disk for inspection/re-entry.
	assert.equal(git("rev-list", "--count", "main..pine/w-sub").trim(), "0", "no auto-commit while open");
	assert.deepEqual(fs.readdirSync(path.join(dir, ".pine", "worktrees")).sort(), ["w-sub", "w-sub-2"], "changed worktrees stay open; untouched one removed");
	assert.doesNotMatch(git("branch", "--list", "pine/*"), /pine\/w-sub-3/);
	// GET /worktrees lists them as owned task worktrees (not orphans).
	const listedNow = await h.pine.agents.listWorktrees();
	assert.deepEqual(
		listedNow.filter((x) => x.kind === "task").map((x) => [x.agent, x.session, x.branch, x.orphan]).sort(),
		[
			["main", "w", "pine/w-sub", undefined],
			["main", "w", "pine/w-sub-2", undefined],
		],
	);

	// Re-enter "w-sub" to apply a fix and commit, then merge it in the conversation's folder.
	h.mock.state.scripts.fix1 = [{ tools: [bash(`echo ONE-FIXED > a.txt && ${agentGit} commit -qam "fix one"`)] }, { text: "fixed and committed" }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["@@REF:fix1@@"], worktree: "w-sub" })] }]), session: "w", trust: "owner" });
	// The conversation's contextNote reminded it of the open sub-task worktrees.
	const parentReqs = h.mock.state.requests.map((r: any) => JSON.stringify(r.body.messages));
	assert.ok(parentReqs.some((s: string) => /Open sub-task worktrees of this conversation[\s\S]*w-sub[\s\S]*w-sub-2/.test(s)), "contextNote lists open sub-task worktrees");
	const reenterSaid = h.toolResults().at(-1)!;
	assert.match(reenterSaid, /Worktree "w-sub" \(branch pine\/w-sub[\s\S]*1 commit \(a\.txt\)[\s\S]*git merge pine\/w-sub/, reenterSaid);
	assert.equal(git("show", "pine/w-sub:a.txt"), "ONE-FIXED\n");

	// Merge pine/w-sub in main checkout, list open worktrees, remove w-sub-2, and let tidyWorktrees auto-clean merged w-sub.
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{
				tools: [
					bash(`${agentGit} merge -q pine/w-sub && cat a.txt`),
					call("remove_worktree", {}),
					call("remove_worktree", { name: "w-sub-2" }),
				],
			},
		]),
		session: "w",
		trust: "owner",
	});
	const [mergedOut, listOut, dropOut] = h.toolResults().slice(-3);
	assert.match(mergedOut, /ONE-FIXED/);
	assert.match(listOut, /w-sub[\s\S]*w-sub-2/);
	assert.match(dropOut, /Removed sub-task worktree "w-sub-2"/);
	assert.ok(!fs.existsSync(path.join(dir, ".pine", "worktrees", "w-sub-2")));
	assert.deepEqual(await h.pine.agents.tidyWorktrees(), { removed: 1, folded: 0 }, "merged clean sub-task worktree is removed on tidy");
	assert.deepEqual(fs.readdirSync(path.join(dir, ".pine", "worktrees")), []);

	// Rule 11: remove_worktree refuses to touch a conversation's own worktree.
	await h.pine.agents.makeWorktree("main", "w", { name: "own-conv" });
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("remove_worktree", { name: "own-conv" })] }]), session: "w", trust: "owner" });
	assert.match(h.toolResults().at(-1)!, /conversation's own worktree/);
	await h.pine.agents.discardWorktree("main", "w");

	// Without a folder there is nothing to make one of; and a run from outside is not offered worktree or remove_worktree.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["x"], worktree: true })] }]), session: "nofolder", trust: "owner" });
	assert.match(h.toolResults().at(-1)!, /has no folder/);
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ text: "hi" }]), session: "out", trust: "untrusted" });
	const offered = h.mock.state.requests.at(-1).body.tools;
	assert.ok(!JSON.stringify(offered.find((x: any) => x.function?.name === "subagent") ?? {}).includes("worktree"), "no worktree for a run from outside");
	assert.ok(!offered.some((x: any) => x.function?.name === "remove_worktree"), "no remove_worktree for a run from outside");
});

test("worktrees: named worktrees work with pool (>maxParallel), check runs in the same worktree, and delegate supports named re-entry", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ agents: { main: { agent: { subagents: { maxParallel: 2 } } }, helper: {} } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "prs", dir);

	// 3 tasks (> maxParallel: 2, so automatically pooled!) with named worktrees.
	for (const n of [1, 2, 3]) {
		h.mock.state.scripts[`rev${n}`] = [{ tools: [bash(`echo PR-${n} > pr-${n}.txt`)] }, { text: `reviewed pr-${n}` }];
	}
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{
				tools: [
					call("subagent", {
						tasks: ["@@REF:rev1@@", "@@REF:rev2@@", "@@REF:rev3@@"],
						worktree: ["pr-1", "pr-2", "pr-3"],
						note: "Inspect each PR in its own worktree.",
					}),
				],
			},
		]),
		session: "prs",
		trust: "owner",
	});
	const poolOut = h.toolResults().at(-1)!;
	assert.match(poolOut, /Worktree "pr-1" \(branch pine\/pr-1/);
	assert.match(poolOut, /Worktree "pr-2" \(branch pine\/pr-2/);
	assert.match(poolOut, /Worktree "pr-3" \(branch pine\/pr-3/);
	assert.deepEqual(fs.readdirSync(path.join(dir, ".pine", "worktrees")).sort(), ["pr-1", "pr-2", "pr-3"]);

	// Re-enter pr-1 with `check`: the checker runs inside pr-1 and sees the file the fix wrote!
	h.mock.state.scripts.apply1 = [{ tools: [bash(`echo FIXED-1 > pr-1.txt && ${agentGit} add pr-1.txt && ${agentGit} commit -qm "fix 1"`)] }, { text: "applied fix 1" }];
	const prevCheck = h.mock.state.scripts;
	// For the checker, match via a mock response that checks pr-1.txt in its cwd.
	h.mock.state.scripts.chk = [{ tools: [bash("grep -q FIXED-1 pr-1.txt && echo OK || echo MISS")] }, { text: "Verified FIXED-1 in pr-1.txt.\nPASS" }];
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{
				tools: [
					call("subagent", {
						tasks: ["@@REF:apply1@@"],
						worktree: ["pr-1"],
						check: "@@REF:chk@@",
					}),
				],
			},
		]),
		session: "prs",
		trust: "owner",
	});
	assert.equal(prevCheck, h.mock.state.scripts);
	const fixOut = h.toolResults().at(-1)!;
	assert.match(fixOut, /PASS/, fixOut);
	assert.equal(git("show", "pine/pr-1:pr-1.txt"), "FIXED-1\n");

	// Duplicate worktree names in the same parallel call are refused.
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("subagent", { tasks: ["a", "b"], worktree: ["pr-2", "pr-2"] })] }]),
		session: "prs",
		trust: "owner",
	});
	assert.match(h.toolResults().at(-1)!, /cannot share the same worktree/);

	// Delegate with named worktree creates/re-enters and stays open.
	h.mock.state.scripts.del1 = [{ tools: [bash("echo FROM-HELPER > helper.txt")] }, { text: "helper step 1" }];
	h.mock.state.scripts.del2 = [{ tools: [bash("cat helper.txt && echo STEP-2 >> helper.txt")] }, { text: "helper step 2" }];
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{ tools: [call("delegate", { agent: "helper", task: "@@REF:del1@@", worktree: "del-wt" })] },
			{ tools: [call("delegate", { agent: "helper", task: "@@REF:del2@@", worktree: "del-wt" })] },
		]),
		session: "prs",
		trust: "owner",
	});
	assert.equal(fs.readFileSync(path.join(dir, ".pine", "worktrees", "del-wt", "helper.txt"), "utf8"), "FROM-HELPER\nSTEP-2\n");

	// Removing the conversation orphans its unmerged sub-task worktrees (Rule 17: never silently dropped).
	const removed = await h.pine.agents.removeSession("main", "prs");
	assert.ok(removed.worktree, "unmerged sub-task worktree stays as orphan when conversation is removed");
	assert.ok((await h.pine.agents.storage()).orphans.some((o) => o.branch === "pine/pr-2"));
});

test("parsePorcelainV2 extracts branch, upstream ahead/behind, detached HEAD, and dirty counts (including renames)", () => {
	const clean = parsePorcelainV2("# branch.oid abcdef1234567890\0# branch.head next\0# branch.upstream origin/next\0# branch.ab +3 -1\0");
	assert.deepEqual(clean, { branch: "next", base: "origin/next", ahead: 3, behind: 1, dirty: 0 });

	const dirty = parsePorcelainV2(
		[
			"# branch.oid 1234567890abcdef",
			"# branch.head (detached)",
			"1 .M N... 100644 100644 100644 a a src/a.ts",
			"2 R. N... 100644 100644 100644 a a R100 src/new.ts",
			"src/old.ts",
			"? untracked.txt",
			"",
		].join("\0"),
	);
	assert.deepEqual(dirty, { branch: "1234567", ahead: 0, behind: 0, dirty: 3 });
});

test("parseShortStat extracts insertion and deletion line counts", () => {
	assert.deepEqual(parseShortStat(" 12 files changed, 214 insertions(+), 1820 deletions(-)\n"), { added: 214, removed: 1820 });
	assert.deepEqual(parseShortStat(" 1 file changed, 1 insertion(+)\n"), { added: 1, removed: 0 });
	assert.deepEqual(parseShortStat(" 3 files changed, 45 deletions(-)\n"), { added: 0, removed: 45 });
	assert.deepEqual(parseShortStat(""), { added: 0, removed: 0 });
});

test("gitBrief and GET /git/status report branch, dirty line counts, and worktree ahead/behind/merged", boxed, async (t) => {
	const { dir, git } = repository(t);
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "origin", bare);
	git("push", "-q", "-u", "origin", "main");
	// One commit ahead of origin/main + uncommitted deletion + untracked file in the main checkout.
	fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\nfour\n");
	commitIn(dir, "local commit");
	fs.writeFileSync(path.join(dir, "a.txt"), "one\nchanged\n");
	fs.writeFileSync(path.join(dir, "dirty.txt"), "wip1\nwip2\n");

	const brief = await gitBrief(dir);
	// a.txt: -3 +1, dirty.txt (untracked): +2 -> added: 3, removed: 3
	assert.deepEqual(brief, { branch: "main", base: "origin/main", ahead: 1, behind: 0, dirty: 2, added: 3, removed: 3 });

	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "wt", dir);
	const made = await h.pine.agents.makeWorktree("main", "wt");

	const fetchGit = async () => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/git/status?fresh=1`, { headers: { authorization: `Bearer ${h.pine.token}` } });
		assert.equal(res.status, 200);
		return (await res.json()) as { folders: Record<string, any>; worktrees: Record<string, any> };
	};

	// A brand-new untouched worktree is at its base commit and has nothing merged yet: never marked "merged".
	const fresh = await fetchGit();
	assert.deepEqual(fresh.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 0, behind: 0, dirty: 0 });

	// Advancing main makes the untouched worktree behind (not merged); updating it keeps it clean and unmerged.
	fs.writeFileSync(path.join(dir, "base-only.txt"), "base\n");
	git("add", "base-only.txt");
	git("commit", "-qm", "base advance");
	const behind = await fetchGit();
	assert.deepEqual(behind.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 0, behind: 1, dirty: 0 });
	assert.deepEqual(await h.pine.agents.updateWorktree("main", "wt"), { merged: 1 });
	const updated = await fetchGit();
	assert.deepEqual(updated.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 0, behind: 0, dirty: 0 });

	fs.writeFileSync(path.join(made.path, "src", "app.ts"), "export const answer = 42;\n");
	commitIn(made.path, "wt commit");
	fs.writeFileSync(path.join(made.path, "src", "app.ts"), "export const answer = 99;\nexport const extra = true;\n");
	fs.writeFileSync(path.join(made.path, "untracked.txt"), "draft\n");

	const body = await fetchGit();
	assert.deepEqual(body.folders[dir], { branch: "main", base: "origin/main", ahead: 2, behind: 0, dirty: 2, added: 3, removed: 3 });
	// src/app.ts vs merge-base(main, HEAD): -1 +2, untracked.txt: +1 -> added: 3, removed: 1
	assert.deepEqual(body.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 1, behind: 0, dirty: 2, added: 3, removed: 1 });

	// Commit everything in the worktree and advance main with an unrelated commit: total branch diff
	// vs merge-base stays visible (dirty: 0) and is not polluted by commits added later to main.
	execFileSync("git", ["-C", made.path, "add", "src/app.ts", "untracked.txt"], { stdio: "pipe" });
	commitIn(made.path, "commit remaining");
	fs.writeFileSync(path.join(dir, "main-only.txt"), "one\ntwo\nthree\nfour\nfive\n");
	execFileSync("git", ["-C", dir, "add", "main-only.txt"], { stdio: "pipe" });
	commitIn(dir, "advance main");
	const bodyClean = await fetchGit();
	assert.deepEqual(bodyClean.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 2, behind: 1, dirty: 0, added: 3, removed: 1 });

	// Once its own commits are merged back into main (non-FF because main advanced), merged becomes true.
	execFileSync("git", ["checkout", "--", "a.txt"], { cwd: dir, stdio: "pipe" });
	fs.rmSync(path.join(dir, "dirty.txt"));
	await h.pine.agents.mergeWorktree("main", "wt", "merge");
	const mergedBody = await fetchGit();
	assert.deepEqual(mergedBody.worktrees["main:wt"], { branch: "pine/wt", base: "main", ahead: 0, behind: 2, dirty: 0, merged: true });
});

test("worktreeDiffStat picks the closest merge-base across local base and its upstream/origin ref", boxed, async (t) => {
	const { dir, git } = repository(t);
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "origin", bare);
	git("push", "-q", "-u", "origin", "main");
	const initial = git("rev-parse", "HEAD").trim();

	// Advance origin/main with a large commit, then rewind local main so it is stale behind origin/main.
	fs.writeFileSync(path.join(dir, "upstream.txt"), Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
	git("add", "upstream.txt");
	git("commit", "-qm", "upstream advance");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", initial);

	// Make a worktree from stale local main, rebase it onto origin/main, and make a small commit.
	const wt = await make({ folder: dir, name: "rebased", kind: "conversation" });
	execFileSync("git", ["-C", wt.path, "reset", "--hard", "-q", "origin/main"], { stdio: "pipe" });
	fs.writeFileSync(path.join(wt.path, "src", "app.ts"), "export const answer = 42;\nexport const extra = 1;\n");
	commitIn(wt.path, "wt change");

	// Must compare against origin/main (-1 +2), not stale local main (+40 from upstream.txt).
	assert.deepEqual(await worktreeDiffStat(wt.path, wt.base, wt.from, false), { added: 2, removed: 1 });

	// Still works via refs/remotes/origin/<base> even if local main has no configured upstream.
	git("branch", "--unset-upstream", "main");
	assert.deepEqual(await worktreeDiffStat(wt.path, wt.base, wt.from, false), { added: 2, removed: 1 });

	// Works with a non-origin remote configured as upstream (`@{upstream}`).
	git("remote", "rename", "origin", "upstream");
	git("branch", "--set-upstream-to=upstream/main", "main");
	assert.deepEqual(await worktreeDiffStat(wt.path, wt.base, wt.from, false), { added: 2, removed: 1 });

	// Conversely, when local main has unpushed commits ahead of upstream/main and a worktree branches
	// from local main, local main is the closer merge-base and is preferred over stale upstream/main.
	git("reset", "--hard", "-q", "upstream/main");
	fs.writeFileSync(path.join(dir, "local-base.txt"), "a\nb\nc\nd\ne\n");
	git("add", "local-base.txt");
	git("commit", "-qm", "local unpushed commit");
	const wtLocal = await make({ folder: dir, name: "local-ahead", kind: "conversation" });
	fs.writeFileSync(path.join(wtLocal.path, "feature.txt"), "only\nthis\n");
	execFileSync("git", ["-C", wtLocal.path, "add", "feature.txt"], { stdio: "pipe" });
	commitIn(wtLocal.path, "local wt commit");
	assert.deepEqual(await worktreeDiffStat(wtLocal.path, wtLocal.base, wtLocal.from, false), { added: 2, removed: 0 });
});

test("worktreeDiffStat of a worktree attached while the checkout stands on a stale branch counts from a remote's default branch", boxed, async (t) => {
	const { dir, git } = repository(t);
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "upstream", bare);
	git("push", "-q", "upstream", "main");
	git("checkout", "-q", "-b", "stale");
	const wt = await make({ folder: dir, name: "attached", kind: "conversation" });
	assert.equal(wt.base, "stale");

	git("checkout", "-q", "main");
	fs.writeFileSync(path.join(dir, "project.txt"), Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
	git("add", "project.txt");
	git("commit", "-qm", "the project moved on");
	git("push", "-q", "upstream", "main");
	git("checkout", "-q", "stale");
	execFileSync("git", ["-C", wt.path, "reset", "--hard", "-q", "upstream/main"], { stdio: "pipe" });
	fs.writeFileSync(path.join(wt.path, "feature.txt"), "only\nthis\n");
	execFileSync("git", ["-C", wt.path, "add", "feature.txt"], { stdio: "pipe" });
	commitIn(wt.path, "the feature");

	assert.deepEqual(await worktreeDiffStat(wt.path, wt.base, wt.from, false), { added: 42, removed: 0 });
	git("remote", "set-head", "upstream", "main");
	assert.deepEqual(await worktreeDiffStat(wt.path, wt.base, wt.from, false), { added: 2, removed: 0 });
});

test("changes and diffOf since the branch's base list committed, uncommitted and new files, from the same merge-base the side bar counts", boxed, async (t) => {
	const { dir, git } = repository(t);
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "origin", bare);
	git("push", "-q", "-u", "origin", "main");
	const initial = git("rev-parse", "HEAD").trim();
	// origin/main gets a commit that the stale local main does not have (the #221 shape).
	fs.writeFileSync(path.join(dir, "upstream.txt"), "up\nstream\n");
	git("add", "upstream.txt");
	git("commit", "-qm", "upstream advance");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", initial);

	const wt = await make({ folder: dir, name: "since", kind: "conversation" });
	execFileSync("git", ["-C", wt.path, "reset", "--hard", "-q", "origin/main"], { stdio: "pipe" });
	// A local wip commit and a clean tree: what a ticket branch looks like between turns.
	fs.writeFileSync(path.join(wt.path, "a.txt"), "one\nTWO\nthree\nfour\n");
	commitIn(wt.path, "wip: a");
	const since = await branchBase(wt.path, wt.base, wt.from);
	assert.equal(since, git("rev-parse", "origin/main").trim(), "the closest merge-base is origin/main, not stale local main");
	assert.deepEqual((await changes(wt.path)).files, [], "against HEAD the committed branch looks empty");
	const committed = await changes(wt.path, { since });
	assert.deepEqual(committed.files, [{ path: "a.txt", status: "M", added: 2, removed: 1 }]);

	// Uncommitted and new files join the committed ones; base's own file never shows.
	fs.writeFileSync(path.join(wt.path, "src", "app.ts"), "export const answer = 42;\n");
	fs.writeFileSync(path.join(wt.path, "c.md"), "# c\n\nnew\n");
	// A new folder is listed file by file, and a last line without a newline counts, as the chip counts them.
	fs.mkdirSync(path.join(wt.path, "newdir"));
	fs.writeFileSync(path.join(wt.path, "newdir", "x.txt"), "a\nb");
	const all = await changes(wt.path, { since });
	assert.deepEqual(
		[...all.files].sort((x, y) => x.path.localeCompare(y.path)),
		[
			{ path: "a.txt", status: "M", added: 2, removed: 1 },
			{ path: "c.md", status: "?", added: 3 },
			{ path: "newdir/x.txt", status: "?", added: 2 },
			{ path: "src/app.ts", status: "M", added: 1, removed: 1 },
		],
	);
	const sum = all.files.reduce((n, f) => ({ added: n.added + (f.added ?? 0), removed: n.removed + (f.removed ?? 0) }), { added: 0, removed: 0 });
	assert.deepEqual(sum, await worktreeDiffStat(wt.path, wt.base, wt.from, true), "the list adds up to what the side bar chip says");

	const d = await diffOf(wt.path, "a.txt", { since });
	assert.ok(d && d.diff.includes("-two") && d.diff.includes("+TWO") && d.diff.includes("+four"), d?.diff ?? "no diff");
	assert.ok((await diffOf(wt.path, "c.md", { since }))?.diff.includes("+# c"), "a new file is all new");
	assert.equal(await diffOf(wt.path, "../../etc/hosts", { since }), undefined);

	// A file of the base that the branch stopped tracking but kept on disk is one row: what the branch
	// will commit is its deletion. Not a deleted one and a new one of the same path.
	execFileSync("git", ["-C", wt.path, "rm", "-q", "--cached", ".gitignore"], { stdio: "pipe" });
	assert.deepEqual((await changes(wt.path, { since })).files.filter((f) => f.path === ".gitignore"), [{ path: ".gitignore", status: "D", added: 0, removed: 2 }]);
});

test("GET /view/changes and /view/diff with range=base: a worktree conversation's whole branch; refused elsewhere; nothing the repository names runs", boxed, async (t) => {
	const { dir, git } = repository(t);
	const first = git("rev-parse", "HEAD").trim();
	const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-outside-")));
	t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "wt", dir);
	await h.pine.agents.setFolder("main", "plain", dir);
	const made = await h.pine.agents.makeWorktree("main", "wt");
	fs.writeFileSync(path.join(made.path, "src", "app.ts"), "export const answer = 42;\n");
	commitIn(made.path, "wip: answer");
	const marker = path.join(outside, "ran");
	fs.appendFileSync(path.join(dir, ".git", "config"), `[diff]\n\texternal = touch ${marker} #\n[core]\n\tfsmonitor = touch ${marker} #\n[diff "x"]\n\ttextconv = touch ${marker} #\n`);
	fs.writeFileSync(path.join(made.path, ".gitattributes"), "*.ts diff=x\n");

	const get = async (q: string) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/agents/main/view/${q}`, { headers: { authorization: `Bearer ${h.pine.token}` } });
		return { status: res.status, body: (await res.json()) as any };
	};
	const base = await get("changes?session=wt&range=base");
	assert.equal(base.status, 200);
	assert.deepEqual(base.body.since, { base: "main", sha: first }, "from the commit the branch left main at");
	assert.deepEqual(base.body.files, [
		{ path: "src/app.ts", status: "M", added: 1, removed: 1 },
		{ path: ".gitattributes", status: "?", added: 1 },
	]);
	const diff = await get("diff?session=wt&range=base&path=src/app.ts");
	assert.equal(diff.status, 200);
	assert.ok(diff.body.diff.includes("-export const answer = 41;") && diff.body.diff.includes("+export const answer = 42;"), diff.body.diff);
	assert.equal((await get("diff?session=wt&range=base&path=../../etc/hosts")).status, 404);

	// Without range the answer is what it was: only what differs from HEAD, and no `since`.
	const plain = await get("changes?session=wt");
	assert.equal(plain.status, 200);
	assert.equal(plain.body.since, undefined);
	assert.deepEqual(plain.body.files.map((f: { path: string }) => f.path), [".gitattributes"]);

	// A conversation that is not in a worktree has no base; an unknown range is a mistake.
	assert.equal((await get("changes?session=plain&range=base")).status, 404);
	assert.equal((await get("diff?session=plain&range=base&path=a.txt")).status, 404);
	assert.equal((await get("changes?session=wt&range=HEAD~3")).status, 400);
	assert.ok(!fs.existsSync(marker), "nothing the repository's configuration names was run");
});

test("wasMerged ignores worktrees manually fast-forwarded along base, while marking real merges", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const fetchGit = async () => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/git/status?fresh=1`, { headers: { authorization: `Bearer ${h.pine.token}` } });
		assert.equal(res.status, 200);
		return (await res.json()) as { folders: Record<string, any>; worktrees: Record<string, any> };
	};

	// 1. Worktree manually fast-forwarded along main (e.g. `git reset --hard origin/next`), then main advances further.
	await h.pine.agents.setFolder("main", "ff-only", dir);
	const wtReset = await h.pine.agents.makeWorktree("main", "ff-only");
	fs.writeFileSync(path.join(dir, "base1.txt"), "one\n");
	git("add", "base1.txt");
	git("commit", "-qm", "base commit 1");
	const base1 = git("rev-parse", "HEAD").trim();
	execFileSync("git", ["-C", wtReset.path, "reset", "--hard", "-q", base1], { stdio: "pipe" });
	assert.equal((await fetchGit()).worktrees["main:ff-only"].merged, undefined, "reset to base tip is not merged");

	fs.writeFileSync(path.join(dir, "base2.txt"), "two\n");
	git("add", "base2.txt");
	git("commit", "-qm", "base commit 2");
	const afterBase2 = (await fetchGit()).worktrees["main:ff-only"];
	assert.equal(afterBase2.ahead, 0);
	assert.equal(afterBase2.behind, 1);
	assert.equal(afterBase2.merged, undefined, "worktree on base first-parent spine behind base must not show merged");

	// 2. Worktree merged externally via a non-FF merge commit is detected as merged even without mergeWorktree.
	const wtExt = await make({ folder: dir, name: "ext-merge", kind: "conversation" });
	fs.writeFileSync(path.join(wtExt.path, "ext.txt"), "feature\n");
	execFileSync("git", ["-C", wtExt.path, "add", "ext.txt"], { stdio: "pipe" });
	commitIn(wtExt.path, "external feature");
	git("merge", "--no-ff", "--no-edit", "-q", wtExt.branch);
	assert.equal(await wasMerged(wtExt, await status(wtExt)), true, "side branch merged via merge commit is marked merged");
	fs.writeFileSync(path.join(dir, "base3.txt"), "three\n");
	git("add", "base3.txt");
	git("commit", "-qm", "base commit 3");
	assert.equal(await wasMerged(wtExt, await status(wtExt)), true, "stays merged after base advances further");

	// 3. Worktree merged via pine's mergeWorktree as a fast-forward is still marked merged via mergedCommit.
	await h.pine.agents.setFolder("main", "ff-merge", dir);
	const wtFf = await h.pine.agents.makeWorktree("main", "ff-merge");
	fs.writeFileSync(path.join(wtFf.path, "ff.txt"), "fast-forward\n");
	execFileSync("git", ["-C", wtFf.path, "add", "ff.txt"], { stdio: "pipe" });
	commitIn(wtFf.path, "ff feature");
	const ffRes = await h.pine.agents.mergeWorktree("main", "ff-merge", "merge");
	assert.equal(ffRes.how, "ff");
	assert.equal((await fetchGit()).worktrees["main:ff-merge"].merged, true, "FF merge through mergeWorktree shows merged");
});

test("wasMerged ignores a worktree reset to origin/base when local base is stale, while still marking a real remote merge commit", boxed, async (t) => {
	const { dir, git } = repository(t);
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "origin", bare);
	git("push", "-q", "-u", "origin", "main");
	const staleMain = git("rev-parse", "HEAD").trim();

	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const fetchGit = async () => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/git/status?fresh=1`, { headers: { authorization: `Bearer ${h.pine.token}` } });
		assert.equal(res.status, 200);
		return ((await res.json()) as { worktrees: Record<string, any> }).worktrees;
	};

	// 1. Worktree has work, is cancelled via `git reset --hard origin/main` while local `main` lags behind `origin/main`.
	await h.pine.agents.setFolder("main", "cancelled", dir);
	const wtReset = await h.pine.agents.makeWorktree("main", "cancelled");
	fs.writeFileSync(path.join(wtReset.path, "abandoned.txt"), "discarded\n");
	execFileSync("git", ["-C", wtReset.path, "add", "abandoned.txt"], { stdio: "pipe" });
	commitIn(wtReset.path, "abandoned work");

	// Advance origin/main ahead of stale local main.
	fs.writeFileSync(path.join(dir, "upstream1.txt"), "one\n");
	git("add", "upstream1.txt");
	git("commit", "-qm", "upstream 1");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", staleMain);

	execFileSync("git", ["-C", wtReset.path, "reset", "--hard", "-q", "origin/main"], { stdio: "pipe" });
	const sAtTip = (await h.pine.agents.worktreeStatus("main", "cancelled"))!;
	assert.equal(sAtTip.ahead, 0, "reset to origin/main has no unmerged commits");
	assert.equal(sAtTip.merged, true, "reset to origin/main is safe to discard");
	assert.equal(sAtTip.upstreamed, undefined, "being an ancestor of origin/main is not upstreamed by content");
	assert.equal(await wasMerged(sAtTip, sAtTip), false, "reset to origin/main tip must not show merged");
	assert.equal((await fetchGit())["main:cancelled"].merged, undefined, "sidebar omits merged badge after reset to origin/main");

	// Advance origin/main further while local main stays stale: wtReset sits on origin/main's first-parent spine.
	git("reset", "--hard", "-q", "origin/main");
	fs.writeFileSync(path.join(dir, "upstream2.txt"), "two\n");
	git("add", "upstream2.txt");
	git("commit", "-qm", "upstream 2");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", staleMain);

	const sOnSpine = (await h.pine.agents.worktreeStatus("main", "cancelled"))!;
	assert.equal(sOnSpine.ahead, 0);
	assert.equal(sOnSpine.merged, true);
	assert.equal(sOnSpine.upstreamed, undefined);
	assert.equal(await wasMerged(sOnSpine, sOnSpine), false, "worktree on origin/main first-parent spine must not show merged");
	assert.equal((await fetchGit())["main:cancelled"].merged, undefined, "sidebar omits merged badge after origin/main advances");

	// 2. A side branch merged via a real non-FF merge commit on origin/main (while local main stays stale) still counts as merged.
	const wtRemoteMerge = await make({ folder: dir, name: "remote-merge", kind: "conversation" });
	fs.writeFileSync(path.join(wtRemoteMerge.path, "remote-feat.txt"), "feature\n");
	execFileSync("git", ["-C", wtRemoteMerge.path, "add", "remote-feat.txt"], { stdio: "pipe" });
	commitIn(wtRemoteMerge.path, "remote feature");

	git("reset", "--hard", "-q", "origin/main");
	git("merge", "--no-ff", "--no-edit", "-q", wtRemoteMerge.branch);
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", staleMain);

	const sMerged = await status(wtRemoteMerge);
	assert.equal(sMerged.ahead, 0);
	assert.equal(sMerged.merged, true);
	assert.equal(sMerged.upstreamed, undefined);
	assert.equal(await wasMerged(wtRemoteMerge, sMerged), true, "non-FF merge commit on origin/main counts as merged");

	// Stays merged after origin/main advances further.
	git("reset", "--hard", "-q", "origin/main");
	fs.writeFileSync(path.join(dir, "upstream3.txt"), "three\n");
	git("add", "upstream3.txt");
	git("commit", "-qm", "upstream 3");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", staleMain);
	assert.equal(await wasMerged(wtRemoteMerge, await status(wtRemoteMerge)), true, "remote merge commit stays merged after origin/main advances");
});

test("a branch squashed or rebased into its base outside pine counts as merged, local or only on origin", boxed, async (t) => {
	const { dir, git } = repository(t);
	const h = await harness({ pine: { main: "main", http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const fetchGit = async () => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/git/status?fresh=1`, { headers: { authorization: `Bearer ${h.pine.token}` } });
		assert.equal(res.status, 200);
		return ((await res.json()) as { worktrees: Record<string, any> }).worktrees;
	};

	// 1. A branch whose work is nowhere in the base reads as ahead, with its lines counted.
	await h.pine.agents.setFolder("main", "squashed", dir);
	const wt = await h.pine.agents.makeWorktree("main", "squashed");
	fs.writeFileSync(path.join(wt.path, "feature.txt"), "one\ntwo\n");
	execFileSync("git", ["-C", wt.path, "add", "feature.txt"], { stdio: "pipe" });
	commitIn(wt.path, "feature, first half");
	fs.appendFileSync(path.join(wt.path, "feature.txt"), "three\n");
	commitIn(wt.path, "feature, second half");
	const open = (await fetchGit())["main:squashed"];
	assert.equal(open.ahead, 2);
	assert.equal(open.merged, undefined, "work that is in no base is not merged");
	assert.equal(open.added, 3);

	// 2. Squashed into main with git itself (what GitHub's "Squash and merge" does): new sha, same
	// content. Not one commit of the branch is in main, so only the content can say it landed.
	git("merge", "--squash", wt.branch);
	git("commit", "-qm", "feature (#1)");
	// Its two commits became one, so no single patch of the branch is found in main: the branch as
	// a whole has to be compared with what main got since.
	assert.equal(git("cherry", "main", wt.branch).startsWith("+"), true, "commit by commit finds nothing of a squash of several");
	const s = (await h.pine.agents.worktreeStatus("main", "squashed"))!;
	assert.equal(s.upstreamed, true);
	assert.equal(s.ahead, 0, "nothing of it is missing from main");
	assert.equal(s.merged, true);
	assert.equal(await wasMerged(s, s), true);
	const landed = (await fetchGit())["main:squashed"];
	assert.equal(landed.merged, true, "the sidebar shows it merged");
	assert.equal(landed.ahead, 0);
	assert.equal(landed.added, undefined, "and counts none of the landed work as changes");
	assert.equal(landed.removed, undefined);

	// 3. Uncommitted work of its own is still counted, and it still reads merged.
	fs.writeFileSync(path.join(wt.path, "feature.txt"), "one\ntwo\nthree\nfour\n");
	const dirty = (await fetchGit())["main:squashed"];
	assert.equal(dirty.merged, true);
	assert.equal(dirty.dirty, 1);
	assert.equal(dirty.added, 1, "only what is not committed");

	// 4. The merge landed on origin/main only, while local main is stale: the usual state after a
	// pull request is merged on GitHub and nothing was pulled.
	const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-remote-")));
	t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
	execFileSync("git", ["init", "--bare", "-q", bare], { stdio: "pipe" });
	git("remote", "add", "origin", bare);
	git("push", "-q", "-u", "origin", "main");
	const staleMain = git("rev-parse", "HEAD").trim();

	const far = await make({ folder: dir, name: "on-origin", kind: "conversation" });
	fs.writeFileSync(path.join(far.path, "later.txt"), "a\nb\n");
	execFileSync("git", ["-C", far.path, "add", "later.txt"], { stdio: "pipe" });
	commitIn(far.path, "later work");
	assert.equal((await status(far)).ahead, 1);

	// Squash it into main, push that, then rewind local main to where it was.
	git("merge", "--squash", far.branch);
	git("commit", "-qm", "later work (#2)");
	git("push", "-q", "origin", "main");
	git("reset", "--hard", "-q", staleMain);
	const onOrigin = await status(far);
	assert.equal(onOrigin.upstreamed, true, "a merge only origin's copy of the base has still counts");
	assert.equal(onOrigin.ahead, 0);
	assert.equal(await wasMerged(far, onOrigin), true);

	// 5. Rebased onto the base commit by commit (GitHub's "Rebase and merge"), which keeps every
	// commit as a copy of its own.
	const rebased = await make({ folder: dir, name: "rebased", kind: "conversation" });
	fs.writeFileSync(path.join(rebased.path, "two.txt"), "x\n");
	execFileSync("git", ["-C", rebased.path, "add", "two.txt"], { stdio: "pipe" });
	commitIn(rebased.path, "rebased first");
	fs.appendFileSync(path.join(rebased.path, "two.txt"), "y\n");
	commitIn(rebased.path, "rebased second");
	// The base moves on first, so the copies get other parents and other shas than the originals.
	fs.writeFileSync(path.join(dir, "meanwhile.txt"), "base moved\n");
	git("add", "meanwhile.txt");
	git("commit", "-qm", "base moved on");
	git("cherry-pick", `${rebased.branch}~1`, rebased.branch);
	assert.equal(git("rev-parse", "main").trim() === git("rev-parse", rebased.branch).trim(), false, "the copies are other commits");
	const afterRebase = await status(rebased);
	assert.equal(afterRebase.upstreamed, true, "commits copied one by one count as merged");
	assert.equal(afterRebase.ahead, 0);
	assert.equal(await wasMerged(rebased, afterRebase), true);

	// 6. A branch of its own that landed nowhere is untouched by all of this.
	const other = await make({ folder: dir, name: "not-merged", kind: "conversation" });
	fs.writeFileSync(path.join(other.path, "own.txt"), "mine\n");
	execFileSync("git", ["-C", other.path, "add", "own.txt"], { stdio: "pipe" });
	commitIn(other.path, "own work");
	const untouched = await status(other);
	assert.equal(untouched.upstreamed, undefined);
	assert.equal(untouched.ahead, 1);
	assert.equal(untouched.merged, false);
	assert.equal(await wasMerged(other, untouched), false);
});

test("worktrees: branches() probes git repos, detached HEAD, and plain folders; make({ base }) branches from explicit ref and rejects invalid/flag refs", boxed, async (t) => {
	const { dir, git } = repository(t);
	const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-branches-plain-")));
	t.after(() => fs.rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

	// Plain folder returns repo: false without error.
	assert.deepEqual(await branches(plain), { repo: false, branches: [] });

	// Create a second branch `release` with its own commit while keeping `main` checked out.
	git("checkout", "-qb", "release");
	fs.writeFileSync(path.join(dir, "release.txt"), "v1\n");
	git("add", "release.txt");
	git("commit", "-qm", "release commit");
	const releaseTip = git("rev-parse", "HEAD").trim();
	git("checkout", "-q", "main");

	const probed = await branches(dir);
	assert.equal(probed.repo, true);
	assert.equal(probed.head, "main");
	assert.equal(probed.branches[0], "main", "checked-out HEAD branch listed first");
	assert.ok(probed.branches.includes("release"));

	// Validate ref security: flag injection, traversal, and malformed refs are rejected.
	for (const bad of ["", "   ", "--orphan", "-c", "main..release", "main@{0}", "bad ref", "bad.lock", "/leading", "trailing/"]) {
		assert.throws(() => validateBaseRef(bad), /base branch/i, `rejects ${JSON.stringify(bad)}`);
		await assert.rejects(make({ folder: dir, name: "bad", kind: "conversation", base: bad }), /base branch/i);
	}
	await assert.rejects(make({ folder: dir, name: "missing", kind: "conversation", base: "no-such-branch" }), /not found/i);

	// Creating a worktree with explicit `base: "release"` starts at release's commit and records base="release".
	const wt = await make({ folder: dir, name: "from-release", kind: "conversation", base: "release" });
	assert.equal(wt.base, "release");
	assert.equal(wt.from, releaseTip);
	assert.equal(fs.existsSync(path.join(wt.path, "release.txt")), true);
	// Internal pine/* branches are excluded from branches() unless checked out.
	const probedAfter = await branches(dir);
	assert.equal(probedAfter.branches.includes(wt.branch), false, "pine/* branches excluded from base branch list");

	// Detached HEAD probes cleanly.
	git("checkout", "-q", "--detach", "HEAD");
	const detached = await branches(dir);
	assert.equal(detached.repo, true);
	assert.equal(detached.head, undefined);
	assert.equal(detached.detached, true);
	assert.ok(detached.branches.includes("main"));
	assert.ok(detached.branches.includes("release"));
});

test("worktrees: delegate with wait: false settles its worktree and says so in the answer", boxed, async (t) => {
	const { until } = await import("./support/harness.ts");
	const { dir } = repository(t);
	const h = await harness({ pine: { main: "main" }, agents: { main: { agent: { delegates: ["helper"], mode: "auto" } }, helper: { agent: { mode: "auto" } } } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "async-wt", dir);
	const told = (re: RegExp) => h.pine.tasks.list({ agent: "main", session: "async-wt", limit: 20 }).some((x) => x.kind === "notify" && re.test(x.prompt));
	await h.pine.agents.run({ agent: "helper", session: "web", prompt: "a page", tainted: "a web page", trust: "owner" } as any);

	h.mock.state.scripts.clean = [{ text: "CLEAN-ANSWER" }];
	h.mock.state.scripts.dirty = [{ tools: [bash("echo EDIT > async.txt")] }, { tools: [call("read_conversation", { name: "web" })] }, { text: "DIRTY-ANSWER" }];
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{ tools: [call("delegate", { agent: "helper", task: "@@REF:clean@@", worktree: "async-clean", wait: false }), call("delegate", { agent: "helper", task: "@@REF:dirty@@", worktree: "async-dirty", wait: false })] },
			{ text: "dispatched" },
		]),
		session: "async-wt",
		trust: "owner",
	});
	assert.ok(h.toolResult(/in worktree "async-clean" \(branch pine\/async-clean\)/));
	await until(() => told(/CLEAN-ANSWER/) && told(/DIRTY-ANSWER[\s\S]*async-dirty/), 6000, "both answers, the changed worktree named in its own");
	assert.equal(fs.existsSync(path.join(dir, ".pine", "worktrees", "async-clean")), false);
	assert.equal(fs.readFileSync(path.join(dir, ".pine", "worktrees", "async-dirty", "async.txt"), "utf8"), "EDIT\n");
	// Under Origin Trust, owner conversations and owner-initiated delegates never taint.
	const handed = h.pine.tasks.list({ agent: "helper", limit: 20 }).filter((x) => x.meta.notify);
	assert.equal(handed.find((x) => /DIRTY-ANSWER/.test(x.result ?? ""))?.meta.tainted, undefined, "owner delegates never store taint marks");
	assert.equal(handed.find((x) => /CLEAN-ANSWER/.test(x.result ?? ""))?.meta.tainted, undefined, "no mark, no key");
});

test("worktrees: a busy wait: false worktree outlives removeSession and tidying, and is settled when its task ends", boxed, async (t) => {
	const { until } = await import("./support/harness.ts");
	const { dir } = repository(t);
	const h = await harness({ pine: { main: "main" }, agents: { main: { agent: { delegates: ["helper"], mode: "auto" } }, helper: { agent: { mode: "auto" } } } });
	t.after(() => h.close());
	await h.pine.agents.setFolder("main", "async-wt", dir);

	let released = false;
	h.mock.state.scripts.busy = [{ until: () => released, text: "BUSY-DONE" }];
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("delegate", { agent: "helper", task: "@@REF:busy@@", worktree: "async-busy", wait: false })] }, { text: "dispatched" }]),
		session: "async-wt",
		trust: "owner",
	});
	await until(() => h.pine.agents.status().running.some((x) => x.agent === "helper"), 4000, "busy task running");
	const busyPath = path.join(dir, ".pine", "worktrees", "async-busy");
	await h.pine.agents.removeSession("main", "async-wt");
	await h.pine.agents.tidyWorktrees();
	assert.equal(fs.existsSync(busyPath), true, "not removed under the running task");
	released = true;
	await until(() => !h.pine.agents.isTaskWorktreeBusy(busyPath) && !fs.existsSync(busyPath), 6000, "untouched worktree removed once the task ends");
	assert.equal((await h.pine.agents.storage()).orphans.some((o) => o.branch === "pine/async-busy"), false, "orphan record cleared");
});
