import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolLoopGuard } from "../src/loop-guard.ts";

test("ToolLoopGuard detects exact period-3 cycles even with volatile hex addresses, timestamps, and durations, and aborts across cycle steps", () => {
	const guard = new ToolLoopGuard();
	const calls = [
		{ tool: "bash", input: { command: "python3 -c 'print(obj)'" }, result: (i: number) => `<Comment object at 0x7f${(0x100000 + i * 7919).toString(16)}> in 0.${10 + i}s` },
		{ tool: "bash", input: { command: "python3 patch.py" }, result: (i: number) => `done at 2026-12-30T14:00:${String(i % 60).padStart(2, "0")}Z` },
		{ tool: "bash", input: { command: "python3 check.py" }, result: () => "roundtrip ok" },
	];

	let firstNudgeCycle = 0;
	for (let cycle = 1; cycle <= 7; cycle++) {
		for (let step = 0; step < calls.length; step++) {
			const c = calls[step];
			const id = `c_${cycle}_${step}`;
			assert.equal(guard.beforeCall(id, c.tool, c.input), undefined, `cycle ${cycle} step ${step} should not block yet`);
			const nudge = guard.afterResult(id, c.tool, c.input, false, [{ type: "text", text: c.result(cycle) }]);
			if (nudge && !firstNudgeCycle) firstNudgeCycle = cycle;
		}
	}
	assert.equal(firstNudgeCycle, 4, "nudges on 4th identical cycle despite changing ASLR pointers and timestamps");

	// On cycle 8, calling step 0, then step 1, then step 2 of the stuck cycle must block every step and abort on the 3rd.
	const b0 = guard.beforeCall("b0", calls[0].tool, calls[0].input);
	assert.equal(b0?.abort, false);
	const b1 = guard.beforeCall("b1", calls[1].tool, calls[1].input);
	assert.equal(b1?.abort, false);
	const b2 = guard.beforeCall("b2", calls[2].tool, calls[2].input);
	assert.equal(b2?.abort, true, "aborts on 3rd consecutive blocked cycle step");
});

test("ToolLoopGuard does not false-positive when polling outputs changing numeric progress", () => {
	const guard = new ToolLoopGuard();
	const cmd = { command: "sleep 10; tail -1 train.log" };
	for (let i = 1; i <= 15; i++) {
		const id = `p_${i}`;
		assert.equal(guard.beforeCall(id, "bash", cmd), undefined, `poll ${i} should not block`);
		const nudge = guard.afterResult(id, "bash", cmd, false, [
			{ type: "text", text: `Iteration ${i * 100}, loss = ${(2.5 - i * 0.1).toFixed(2)} (elapsed ${i}.2s)` },
		]);
		assert.equal(nudge, undefined, `poll ${i} with changing progress metrics should not nudge`);
	}
});

test("ToolLoopGuard catches digit-incrementing long-argument period-2 cycles", () => {
	const guard = new ToolLoopGuard();
	const pad = "x".repeat(120);
	let nudged = 0;
	let aborted = false;
	for (let i = 1; i <= 14; i++) {
		const writeCmd = { command: `cat > /tmp/scratch${i}.ts <<'EOF'\n// ${pad}\nexport const v = ${i};\nEOF` };
		const runCmd = { command: `npx tsc --noEmit /tmp/scratch${i}.ts` };
		for (const [k, input, out] of [
			["w", writeCmd, "ok"],
			["r", runCmd, `scratch${i}.ts(2,1): error TS2589`],
		] as const) {
			const id = `${k}_${i}`;
			const hit = guard.beforeCall(id, "bash", input);
			if (hit) {
				if (hit.abort) {
					aborted = true;
					break;
				}
				continue;
			}
			const n = guard.afterResult(id, "bash", input, k === "r", [{ type: "text", text: out }]);
			if (n) nudged++;
		}
		if (aborted) break;
	}
	assert.ok(nudged > 0, "nudged on digit-incrementing period-2 cycle");
	assert.equal(aborted, true, "aborted after repeated blocks on digit-incrementing period-2 cycle");
});
