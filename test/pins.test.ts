import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPinRoom, MAX_PINS, pinId } from "../src/pins.ts";

test("pins: with the limit reached the same message can be pinned again, and another one cannot", () => {
	const pins = Array.from({ length: MAX_PINS }, (_, task) => ({ id: pinId(task, "answer", "text", false) }));
	checkPinRoom(pins, pinId(0, "answer", "text", false));
	assert.throws(() => checkPinRoom(pins, pinId(0, "prompt", "text", false)));
	assert.throws(() => checkPinRoom(pins, pinId(0, "answer", "text", true)));
	checkPinRoom(pins.slice(1), pinId(0, "answer", "text", true));
});
