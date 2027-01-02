import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sandboxAvailable } from "../src/security.ts";
import { make, update } from "../src/worktrees.ts";

const boxed = { skip: !sandboxAvailable() };

const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

function gitIn(dir: string, ...args: string[]): string {
	return execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
		stdio: "pipe",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
	}).toString();
}

/** Creates a local bare remote + a cloned repo + a second pusher checkout so remote advances without fetching the clone. */
function repoWithRemote(t: { after(fn: () => void): void }) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-wt-fetch-")));
	t.after(() => rm(root));
	const bare = path.join(root, "remote.git");
	const work = path.join(root, "work");
	const pusher = path.join(root, "pusher");
	fs.mkdirSync(bare);
	gitIn(bare, "init", "-q", "--bare", "-b", "next");

	fs.mkdirSync(work);
	gitIn(work, "init", "-q", "-b", "next");
	fs.writeFileSync(path.join(work, "file.txt"), "v1\n");
	gitIn(work, "add", ".");
	gitIn(work, "commit", "-q", "-m", "v1");
	gitIn(work, "remote", "add", "origin", bare);
	gitIn(work, "push", "-q", "-u", "origin", "next");

	execFileSync("git", ["clone", "-q", bare, pusher], {
		stdio: "pipe",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
	});

	const pushRemote = (content: string, msg: string) => {
		fs.writeFileSync(path.join(pusher, "file.txt"), content);
		gitIn(pusher, "add", ".");
		gitIn(pusher, "commit", "-q", "-m", msg);
		gitIn(pusher, "push", "-q", "origin", "next");
		return gitIn(pusher, "rev-parse", "HEAD").trim();
	};
	return { root, bare, work, pushRemote };
}

test("worktrees: make({ base: origin/next }) and update() auto-fetch remote-tracking base refs and fall back cleanly when unreachable", boxed, async (t) => {
	const { bare, work, pushRemote } = repoWithRemote(t);

	// Advance bare remote without fetching in `work`; local origin/next is now stale.
	const v2 = pushRemote("v2\n", "v2 on remote");
	assert.notEqual(gitIn(work, "rev-parse", "origin/next").trim(), v2);

	// Creating a conversation worktree from `origin/next` fetches v2 automatically.
	const w = await make({ folder: work, name: "fresh-remote", kind: "conversation", base: "origin/next" });
	assert.equal(w.base, "origin/next");
	assert.equal(w.from, v2, "started from fetched remote tip, not stale local origin/next");
	assert.equal(fs.readFileSync(path.join(w.path, "file.txt"), "utf8"), "v2\n");

	// Advance bare remote again; update() fetches and merges v3 even though local behind was 0.
	const v3 = pushRemote("v3\n", "v3 on remote");
	const res = await update(w);
	assert.deepEqual(res, { merged: 1 });
	assert.equal(fs.readFileSync(path.join(w.path, "file.txt"), "utf8"), "v3\n");
	assert.equal(gitIn(w.path, "rev-parse", "HEAD").trim(), v3);

	// Updating again when already up to date returns merged: 0 without error.
	assert.deepEqual(await update(w), { merged: 0 });

	// Removing the remote simulates offline/unreachable: make() falls back to the cached local origin/next.
	rm(bare);
	const offline = await make({ folder: work, name: "offline-fallback", kind: "conversation", base: "origin/next" });
	assert.equal(offline.from, v3, "falls back to cached local origin/next when remote is unreachable");
});

test("worktrees (Rule 11): auto-fetch refuses repositories whose local .git/config sets executable or protocol overrides", boxed, async (t) => {
	const { root, work, pushRemote } = repoWithRemote(t);
	const stale = gitIn(work, "rev-parse", "origin/next").trim();
	const v2 = pushRemote("v2\n", "v2 on remote");
	const marker = path.join(root, "pwned");

	// Poison repo-local .git/config with remote.origin.uploadpack pointing to a command that creates `marker`.
	const evil = path.join(root, "evil.sh");
	fs.writeFileSync(evil, `#!/bin/sh\necho pwn > "${marker}"\nexit 1\n`, { mode: 0o755 });
	gitIn(work, "config", "--local", "remote.origin.uploadpack", evil);

	const w1 = await make({ folder: work, name: "poison-uploadpack", kind: "conversation", base: "origin/next" });
	assert.equal(fs.existsSync(marker), false, "repo-local uploadpack must never execute");
	assert.equal(w1.from, stale, "refuses fetch and falls back to cached local ref");
	gitIn(work, "config", "--local", "--unset", "remote.origin.uploadpack");

	// Poison repo-local .git/config with core.sshCommand / credential.helper.
	gitIn(work, "config", "--local", "credential.helper", `!${evil}`);
	const w2 = await make({ folder: work, name: "poison-cred", kind: "conversation", base: "origin/next" });
	assert.equal(fs.existsSync(marker), false, "repo-local credential.helper must never execute");
	assert.equal(w2.from, stale);
	gitIn(work, "config", "--local", "--unset", "credential.helper");

	// Poison remote URL with ext:: helper syntax.
	const realUrl = gitIn(work, "config", "--local", "--get", "remote.origin.url").trim();
	gitIn(work, "config", "--local", "remote.origin.url", `ext::${evil}`);
	const w3 = await make({ folder: work, name: "poison-ext", kind: "conversation", base: "origin/next" });
	assert.equal(fs.existsSync(marker), false, "ext:: remote URL must never execute");
	assert.equal(w3.from, stale);

	// Restoring clean config lets auto-fetch succeed normally.
	gitIn(work, "config", "--local", "remote.origin.url", realUrl);
	const clean = await make({ folder: work, name: "clean-again", kind: "conversation", base: "origin/next" });
	assert.equal(clean.from, v2);
});
