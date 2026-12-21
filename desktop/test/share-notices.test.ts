import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GuestShareSnapshot } from "../src/bridge.ts";
import { formatEvent, formatJoinNotice } from "../src/event-format.ts";
import { applyGuestShareEvent } from "../src/guest-share-state.ts";

describe("share chat notices", () => {
	it("formats guest and remote-agent join notices consistently for EventRow", () => {
		assert.deepEqual(
			formatJoinNotice({ kind: "guest", name: "Chrome on Mac", grantId: "g1", role: "chat" }),
			{ label: "share: peer joined", body: "Chrome on Mac", meta: ["can chat"] },
		);
		assert.deepEqual(
			formatJoinNotice({ kind: "guest", name: "Safari on iPhone", grantId: "g2", role: "viewer" }),
			{ label: "share: peer joined", body: "Safari on iPhone", meta: ["view only"] },
		);
		// Legacy persisted join records had no `role` field and were always `"chat"`.
		assert.deepEqual(
			formatJoinNotice({ kind: "guest", name: "Legacy Peer", grantId: "g0" }),
			{ label: "share: peer joined", body: "Legacy Peer", meta: ["can chat"] },
		);
		assert.deepEqual(
			formatJoinNotice({ kind: "remote-agent", name: "pine-social", hostName: "abernier", sandboxed: true }),
			{ label: "share: agent joined", body: "pine-social (abernier's agent)", meta: ["sandboxed"] },
		);
		assert.deepEqual(
			formatJoinNotice({ kind: "remote-agent", name: "pine-social", sandboxed: true }),
			{ label: "share: agent joined", body: "pine-social", meta: ["sandboxed"] },
		);
	});

	it("keeps share notices as single flat non-expandable EventRow lines", () => {
		const shared = formatEvent("share: chat shared", "Can chat");
		assert.equal(shared.title, "share: chat shared");
		assert.equal(shared.summary, "Can chat");
		assert.equal(shared.expandable, false);

		const joined = formatEvent("share: peer joined", "Chrome on Mac");
		assert.equal(joined.title, "share: peer joined");
		assert.equal(joined.summary, "Chrome on Mac");
		assert.equal(joined.expandable, false);
	});

	it("reduces live notice and join_event stream events into guest snapshots without duplicating task ids", () => {
		const base: GuestShareSnapshot = {
			shareId: "g1",
			role: "chat",
			title: "Shared thread",
			hostName: "mbp2",
			agent: { id: "dev" },
			session: "main",
			running: false,
			turns: [],
		};
		const afterNotice = applyGuestShareEvent(base, {
			ts: 1_700_000_001_000,
			kind: "notice",
			taskId: 10,
			notice: { label: "share: chat shared", body: "Can chat", meta: ["single-use", "24h"] },
		});
		assert.equal(afterNotice.turns.length, 1);
		assert.equal(afterNotice.turns[0].kind, "notice");
		assert.deepEqual(afterNotice.turns[0].notice, { label: "share: chat shared", body: "Can chat", meta: ["single-use", "24h"] });

		// Duplicate taskId must be ignored
		const afterDup = applyGuestShareEvent(afterNotice, {
			ts: 1_700_000_001_000,
			kind: "notice",
			taskId: 10,
			notice: { label: "share: chat shared", body: "Can chat", meta: ["single-use", "24h"] },
		});
		assert.equal(afterDup.turns.length, 1);

		const afterJoin = applyGuestShareEvent(afterDup, {
			ts: 1_700_000_002_000,
			kind: "join_event",
			taskId: 11,
			joinEvent: { kind: "guest", name: "Safari on iPhone", grantId: "g2", role: "viewer" },
		});
		assert.equal(afterJoin.turns.length, 2);
		assert.equal(afterJoin.turns[1].kind, "join");
		assert.equal(afterJoin.turns[1].joinEvent?.role, "viewer");
	});
});
