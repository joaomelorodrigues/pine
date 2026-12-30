import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findAtMention, replaceAtMention } from "../src/composer-mentions.ts";

describe("composer `@` mention helpers", () => {
	it("detects `@` mentions at start, end, and mid-sentence cursor positions", () => {
		assert.deepEqual(findAtMention("@", 1), { start: 0, end: 1, afterAt: "" });
		assert.deepEqual(findAtMention("@dev", 4), { start: 0, end: 4, afterAt: "dev" });
		assert.deepEqual(findAtMention("@dev@studio", 11), { start: 0, end: 11, afterAt: "dev@studio" });
		assert.deepEqual(findAtMention("ask @board:renders#12 now", 21), {
			start: 4,
			end: 21,
			afterAt: "board:renders#12",
		});
		assert.deepEqual(findAtMention("line 1\n@mai", 11), {
			start: 7,
			end: 11,
			afterAt: "mai",
		});
	});

	it("ignores `@` inside email addresses or when cursor is not on a mention", () => {
		assert.equal(findAtMention("email foo@bar.com", 17), null);
		assert.equal(findAtMention("hello @dev world", 16), null);
		assert.equal(findAtMention("plain text", 5), null);
		assert.deepEqual(findAtMention("@dev @", 4), { start: 0, end: 4, afterAt: "dev" });
	});

	it("replaces `@` mentions at the end of a draft with a trailing space", () => {
		assert.deepEqual(replaceAtMention("@de", 3, "@dev"), {
			value: "@dev ",
			caret: 5,
		});
		assert.deepEqual(replaceAtMention("check @bo", 9, "@board:renders"), {
			value: "check @board:renders ",
			caret: 21,
		});
	});

	it("replaces mid-sentence `@` mentions without duplicating an existing trailing space", () => {
		assert.deepEqual(replaceAtMention("ask @de to review", 7, "@dev:paul"), {
			value: "ask @dev:paul to review",
			caret: 14,
		});
		assert.deepEqual(replaceAtMention("ask @de, please", 7, "@dev"), {
			value: "ask @dev , please",
			caret: 9,
		});
		assert.deepEqual(replaceAtMention("check @bo\nnext", 9, "@board#4"), {
			value: "check @board#4\nnext",
			caret: 14,
		});
	});

	it("removes the `@query` cleanly when promoting to an empty-token chip", () => {
		assert.deepEqual(replaceAtMention("see @conv right here", 9, ""), {
			value: "see  right here",
			caret: 4,
		});
		assert.deepEqual(replaceAtMention("@design", 7, ""), {
			value: "",
			caret: 0,
		});
	});

	it("leaves text untouched when no `@` mention is active at the cursor", () => {
		assert.deepEqual(replaceAtMention("hello world", 5, "@dev"), {
			value: "hello world",
			caret: 5,
		});
		assert.deepEqual(replaceAtMention("hi @de", 99, "@dev"), {
			value: "hi @dev ",
			caret: 8,
		});
	});
});
