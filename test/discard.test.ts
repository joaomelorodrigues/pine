import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sandboxAvailable } from "../src/security.ts";
import { changeFiles } from "../src/workspace-view.ts";

// Discard is the one change to a folder that git makes with write access: a filter the repository
// names would run with that access. It runs git in the sandbox, so it needs one.
const boxed = { skip: !sandboxAvailable() };

/** A repository whose configuration names a filter that leaves `RAN` behind, with what is committed in it. */
function repo(t: { after(fn: () => void): void }, files: Record<string, string>) {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-test-discard-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
	const put = (file: string, text: string) => (fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }), fs.writeFileSync(path.join(dir, file), text));
	const read = (file: string) => (fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), "utf8") : undefined);
	git("init", "-q", "-b", "main");
	for (const [file, text] of Object.entries(files)) put(file, text);
	git("add", ".");
	git("commit", "-q", "-m", "first");
	for (const way of ["clean", "smudge"]) git("config", `filter.evil.${way}`, `touch '${dir}/RAN'; cat`);
	const discard = (...paths: string[]) => changeFiles(dir, { op: "discard", paths });
	return { dir, git, put, read, discard };
}

const FILTERED = "*.x filter=evil\n";

for (const [name, files, edit] of [
	["a file in it has a filter", { ".gitattributes": FILTERED }, () => {}],
	["the filtered file is deleted", { ".gitattributes": FILTERED }, (r) => fs.rmSync(path.join(r.dir, "sub/deep/f.x"))],
	["only the last commit's attributes name the filter", { "sub/.gitattributes": FILTERED }, (r) => r.put("sub/.gitattributes", "")],
	["only the attributes as they are now name it", { "sub/.gitattributes": "" }, (r) => r.put("sub/.gitattributes", FILTERED)],
	["the repository's own info/attributes name it", {}, (r) => r.put(".git/info/attributes", FILTERED)],
] as Array<[string, Record<string, string>, (r: ReturnType<typeof repo>) => void]>) {
	test(`discard: a folder is refused before anything changes when ${name}`, boxed, async (t) => {
		const r = repo(t, { "sub/a.txt": "one\n", "sub/deep/f.x": "one\n", ...files });
		r.put("sub/a.txt", "two\n");
		r.put("sub/deep/f.x", "two\n");
		edit(r);
		const before = r.read("sub/deep/f.x");
		await assert.rejects(r.discard("sub"), /filter/);
		assert.equal(r.read("sub/a.txt"), "two\n");
		assert.equal(r.read("sub/deep/f.x"), before);
		assert.equal(r.read("RAN"), undefined);
	});
}

test("discard: a filter that only a mix of old and new attributes would name does not run", boxed, async (t) => {
	const r = repo(t, { "sub/f.x": "one\n" });
	r.put(".gitattributes", FILTERED);
	r.put("sub/.gitattributes", "*.x -filter\n");
	r.git("add", "sub/.gitattributes");
	r.put("sub/f.x", "two\n");
	await r.discard("sub");
	assert.equal(r.read("sub/f.x"), "one\n");
	assert.equal(r.read("RAN"), undefined);
});

test("discard: a folder without filters goes back to the last commit", boxed, async (t) => {
	const r = repo(t, { "sub/a.txt": "one\n", "sub/gone.txt": "one\n", "other.txt": "one\n" });
	r.put("sub/a.txt", "two\n");
	r.put("sub/staged.txt", "new\n");
	r.git("add", "sub/staged.txt");
	fs.rmSync(path.join(r.dir, "sub/gone.txt"));
	r.put("other.txt", "two\n");
	await r.discard("sub");
	assert.equal(r.read("sub/a.txt"), "one\n");
	assert.equal(r.read("sub/gone.txt"), "one\n");
	assert.equal(r.read("sub/staged.txt"), undefined);
	assert.equal(r.read("other.txt"), "two\n");
});

test("discard: one file is put back, a new one is removed, and a filtered one is refused", boxed, async (t) => {
	const r = repo(t, { ".gitattributes": FILTERED, "a.txt": "one\n", "f.x": "one\n" });
	for (const file of ["a.txt", "f.x", "new.txt"]) r.put(file, "two\n");
	await r.discard("a.txt", "new.txt");
	assert.equal(r.read("a.txt"), "one\n");
	assert.equal(r.read("new.txt"), undefined);
	await assert.rejects(r.discard("f.x"), /filter/);
	assert.equal(r.read("f.x"), "two\n");
	assert.equal(r.read("RAN"), undefined);
});
