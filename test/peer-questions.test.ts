// What a remote agent asks in a direct peer chat: which messages answer it where it was asked, and how it comes into the peer's transcript.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { remoteTasksToDirectMessages } from "../src/peers.ts";
import { openDb, TaskStore } from "../src/store.ts";
import type { TaskMeta } from "../src/types.ts";

test("peer questions: only what the owner wrote in a direct peer chat answers them, not what a peer's agent hands over", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-peer-questions-"));
	const db = openDb(dir);
	try {
		const tasks = new TaskStore(db);
		const say = (session: string, meta: Partial<TaskMeta>, parent?: number) => tasks.insert({ agent: "dev", session, kind: "delegate", prompt: "x", status: "done", priority: 0, created: 1000, hops: 0, parent, depth: 0, meta: { trust: "owner", peerFrom: "laptop", ...meta } });
		const first = say("peer-laptop", { peerDirect: true, asked: [{ question: "Which database?" }] });
		const id = tasks.addQuestion(first.id, 0, 1000);
		const now = () => tasks.questions({ id }).map((q) => [q.state, q.by]);
		const open = [["open", undefined]];
		assert.deepEqual(now(), open, "the message that led to it does not answer it");

		say("peer-laptop", {});
		say("peer-laptop", { peerDirect: true, tainted: "web" });
		say("peer-laptop", { peerDirect: true, trust: "untrusted" });
		say("peer-laptop", { peerDirect: true }, first.id);
		say("peer-laptop-other", { peerDirect: true });
		assert.deepEqual(now(), open);

		say("peer-laptop", { peerDirect: true });
		assert.deepEqual(now(), [["answered", "message"]]);
		assert.equal(tasks.settleQuestion(id, "cancelled", "api"), false, "settled already");
	} finally {
		db.close();
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	}
});

test("peer questions: a synced transcript keeps what a turn asked with the peer's task, and drops what is no question", () => {
	const task = (id: number, meta: Record<string, unknown>, result = "") => ({ id, agent: "dev", session: "peer-laptop", kind: "delegate", status: "done", prompt: "[task from peer laptop]\nhello", result, created: id * 10, finished: id * 10 + 5, depth: 0, meta });
	const synced = remoteTasksToDirectMessages([task(1, { asked: [{ question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }], when: 12 }, { question: " " }, null] }), task(2, { asked: "no list" }, "done")]);
	assert.deepEqual(synced, [
		{ id: "rt-1-u", role: "user", text: "hello", ts: 10 },
		{ id: "rt-1-a", role: "assistant", text: "", asked: [{ question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }], when: 12 }], task: 1, ts: 15 },
		{ id: "rt-2-u", role: "user", text: "hello", ts: 20 },
		{ id: "rt-2-a", role: "assistant", text: "done", ts: 25 },
	]);
});
