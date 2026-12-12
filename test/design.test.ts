import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { designEntryPath } from "../src/design-store.ts";

test("a design export cannot follow a parent link into a sibling workspace", () => {
	const dir = path.resolve("designs", "poster");
	const target = path.join(dir, "exports", "page.pdf");
	const local = path.join(dir, "saved");
	assert.equal(designEntryPath(dir, target, local), path.join(local, "page.pdf"));
	assert.throws(() => designEntryPath(dir, target, path.resolve("designs", "poster-copy")));
});
