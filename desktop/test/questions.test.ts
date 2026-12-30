import assert from "node:assert/strict";
import { test } from "node:test";
import { isOwnerQuestionReply } from "../src/questions.ts";

test("only a message of the owner's own closes the questions before it", () => {
	const meta = { trust: "owner" };
	assert.equal(isOwnerQuestionReply({ kind: "prompt", meta }), true);
	assert.equal(isOwnerQuestionReply({ kind: "event", reply: { source: "telegram" }, meta }), true);
	assert.equal(isOwnerQuestionReply({ kind: "delegate", meta: { ...meta, peerDirect: true } }), true);

	assert.equal(isOwnerQuestionReply({ kind: "delegate", meta }), false);
	assert.equal(isOwnerQuestionReply({ kind: "event", meta }), false);
	assert.equal(isOwnerQuestionReply({ kind: "notify", meta }), false);
	assert.equal(isOwnerQuestionReply({ kind: "prompt", meta: { ...meta, answers: 3 } }), false);
	assert.equal(isOwnerQuestionReply({ kind: "prompt", meta: { ...meta, tainted: "web" } }), false);
	assert.equal(isOwnerQuestionReply({ kind: "prompt", parent: 4, meta }), false);
});
