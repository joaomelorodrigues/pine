import assert from "node:assert/strict";
import test from "node:test";
import { approvalWhole } from "../src/approval-view.ts";

test("a settled approval opens on all that was asked: the command first, then its facts", () => {
	const facts = [{ label: "Mode", value: "Background process" }, { label: "Timeout", value: "60s" }];
	const code = "npm run build\nnpm test";
	assert.equal(approvalWhole({ tool: "bash", summary: "", details: { headline: "Run shell command", code } }), code);
	assert.equal(approvalWhole({ tool: "bash", summary: "", details: { headline: "Run shell command", code, facts, more: { label: "Note", text: "said before" } } }), `${code}\n\nMode: Background process\nTimeout: 60s\nsaid before`);
	assert.equal(approvalWhole({ tool: "send", summary: "", details: { headline: "Send it", facts } }), "Send it\nMode: Background process\nTimeout: 60s");
	assert.equal(approvalWhole({ tool: "bash", summary: "", details: { headline: "Run shell command", code: "printf '\x1b[31m'" } }), "printf '␛[31m'");
});
