import { test } from "node:test";
import assert from "node:assert/strict";
import { titleDue } from "../src/reply-suggest.ts";

test("a conversation's title is asked for once and then stays", () => {
	assert.equal(titleDue(0), false);
	assert.equal(titleDue(1), true);
	assert.equal(titleDue(2), true, "one retry when the first answer brought none");
	assert.equal(titleDue(3, { text: "", of: 2 }), false, "and no more than one");
	for (const messages of [1, 2, 3, 6, 50]) {
		assert.equal(titleDue(messages, { text: "Trip to Rome", of: 1 }), false, `written, at ${messages} messages`);
		assert.equal(titleDue(messages, { text: "", of: 1, pending: "Trip to Rome" }), false, `proposed, at ${messages} messages`);
		assert.equal(titleDue(messages, { text: "", of: 1, avoid: ["Trip to Rome"] }), false, `dismissed, at ${messages} messages`);
	}
	assert.equal(titleDue(2, { text: "Trip to Rome", of: 5 }), false, "messages taken back do not change it either");
});
