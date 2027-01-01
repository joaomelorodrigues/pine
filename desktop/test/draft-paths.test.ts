import assert from "node:assert/strict";
import { test } from "node:test";
import { pathNames } from "../../src/attached.ts";
import { promptTopic } from "../../src/util.ts";
import { cleanNewWindowOptions } from "../electron/window-layout.ts";
import { pathMention, splitNamed, splitPaths, withAllPaths, withPaths } from "../src/text.ts";

const site = { name: "site", path: "/Users/me/site/" };
const old = { name: "site old", path: "/Users/me/site old/" };
const shot = { name: "shot.png" };

test("a path written into a message is read back whole, on every system", () => {
	for (const path of ["/Users/me/My files/", "C:\\Users\\me\\a b.txt", "\\\\nas\\share\\"]) {
		assert.deepEqual(splitPaths(`see ${pathMention(path)}, please`).map((s) => s.path ?? s.text), ["see ", path, ", please"]);
	}
	assert.deepEqual(splitPaths('mail me@"/x" or @"not a path"'), [{ text: 'mail me@"/x" or @"not a path"' }]);
});

test("a draft's short names become their paths: the longest name first, and never part of a word", () => {
	assert.deepEqual(splitNamed("@site old and @site, not @sites", [site, old]).flatMap((s) => s.path ?? []), [old.path, site.path]);
	assert.equal(withPaths("look at @site and @shot.png", [site, shot]), 'look at @"/Users/me/site/" and @shot.png');
});

test("what is sent and kept has every path, and the draft's attachments are not touched", () => {
	const attached = [site, old, shot];
	assert.equal(withAllPaths("look at @site", attached), 'look at @"/Users/me/site/" @"/Users/me/site old/"');
	assert.equal(withAllPaths("", [old]), '@"/Users/me/site old/"');
	assert.equal(withAllPaths(" plain ", [shot]), " plain ");
	assert.deepEqual(attached, [site, old, shot]);
});

test("a title has the names of paths, not the paths", () => {
	assert.equal(pathNames('tidy @"/Users/me/My files/" and @"C:\\work\\a.txt"'), "tidy My files and a.txt");
	assert.equal(promptTopic('tidy @"/Users/me/Documents/a/long/way/down/My files/"'), "tidy My files");
});

test("a draft moved to another window keeps its paths, and only whole paths of a length one can have", () => {
	const kept = (path: unknown) => cleanNewWindowOptions({ draft: { draft: "@site", attachments: [{ name: "site", size: 0, data: "", path }] } })?.draft?.attachments;
	for (const path of [site.path, "C:\\work\\", "\\\\nas\\share"]) assert.deepEqual(kept(path), [{ name: "site", size: 0, data: "", path }]);
	for (const path of ["site/", "../site", "", 7, null, "/a\0b", `/${"a".repeat(4096)}`]) assert.deepEqual(kept(path), []);
});
