import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodoEntry, WorkLists } from "../src/api.ts";
import { compareTodoEntries, workSections } from "../src/lenses.ts";
import { viewStateOf } from "../src/view-state.ts";
import { World } from "../src/view-world.ts";

const entry = (agent: string, session: string, statuses: Array<"pending" | "in_progress" | "done">, updated?: number): TodoEntry => ({
	agent,
	session,
	items: statuses.map((status, i) => ({ text: `step ${i + 1}`, status })),
	...(updated !== undefined ? { updated } : {}),
});

test("step lists: active/in-progress and incomplete lists sort ahead of all-done lists, most recently active first", () => {
	const lists: WorkLists = {
		boards: [],
		goals: [],
		swarms: [],
		todos: [
			entry("alpha", "old-done", ["done", "done"], 5000),
			entry("beta", "newer-done", ["done"], 9000),
			entry("gamma", "pending-old", ["done", "pending"], 1000),
			entry("delta", "pending-new", ["pending"], 4000),
			entry("eps", "working-old", ["done", "in_progress", "pending"], 2000),
			entry("zeta", "working-new", ["in_progress"], 3000),
		],
	};

	const sections = workSections(["kind"], lists, { scope: [], order: [], filters: [] });
	const todoSec = sections.find((s) => s.kind === "todos");
	assert.ok(todoSec);
	assert.deepEqual(
		todoSec.items.map((w) => (w.kind === "todos" ? `${w.todos.agent}:${w.todos.session}` : "")),
		[
			"zeta:working-new",
			"eps:working-old",
			"delta:pending-new",
			"gamma:pending-old",
			"beta:newer-done",
			"alpha:old-done",
		],
	);

	// Falls back to conversation recency (`lastOf`) when `updated` is missing (e.g. older daemon).
	const a = entry("dev", "a", ["in_progress"]);
	const b = entry("dev", "b", ["in_progress"]);
	const last: Record<string, number> = { "dev:a": 100, "dev:b": 500 };
	assert.ok(compareTodoEntries(b, a, (ag, s) => last[`${ag}:${s}`]) < 0);
});

test("view-state and Overview: board task numeric progress passes through allow-listed with zero free text", () => {
	const world = new World();
	world.setPlaces([{ id: "dev", main: true, color: "#4f8ef7", mode: "auto", description: "" }]);
	world.setBoards([
		{
			id: 1,
			scope: "local",
			agent: "dev",
			session: "main",
			name: "",
			counts: { open: 0, taken: 1, done: 0, failed: 0, blocked: 0, notes: 0 },
			runs: [],
			tasks: [
				{
					id: 7,
					state: "taken",
					after: [],
					holder: "dev",
					by: "owner",
					created: 1000,
					updated: 2000,
					notes: 0,
					outside: false,
					// Even if hostile free text is injected into the brief, view-world/view-state MUST drop it.
					progress: { current: 42, total: 100, etaSec: 18, updatedAt: 3000, label: "SECRET LABEL", unit: "SECRET_UNIT" },
				},
			],
		},
	]);

	const state = viewStateOf(world, { colorOf: () => "#4f8ef7", holdings: new Map(), dark: true });
	const serialized = JSON.stringify(state);
	assert.ok(!serialized.includes("SECRET LABEL"), "label must never enter ViewState");
	assert.ok(!serialized.includes("SECRET_UNIT"), "unit must never enter ViewState");
	const task = state.boards[0].tasks[0];
	assert.deepEqual(task.progress, { current: 42, total: 100, etaSec: 18 });
	assert.equal(task.agent, "dev");
});
