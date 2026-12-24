import { test } from "node:test";
import assert from "node:assert/strict";
import { titleDue } from "../src/titles.ts";

test("a conversation's title is written once and then stays", () => {
	assert.equal(titleDue(0), false);
	assert.equal(titleDue(1), true);
	assert.equal(titleDue(4), true, "one that could not be written is tried again");
	for (const messages of [1, 2, 3, 6, 50]) assert.equal(titleDue(messages, { text: "Trip to Rome", of: 1 }), false, `at ${messages} messages`);
	assert.equal(titleDue(2, { text: "Trip to Rome", of: 5 }), false, "messages taken back do not change it either");
});
