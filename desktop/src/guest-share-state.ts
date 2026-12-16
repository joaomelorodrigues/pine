// Pure incremental reducer for live guest shared-conversation events.
import type { GuestShareEntry, GuestShareSnapshot, GuestShareStreamEvent } from "./bridge.ts";

/** Apply one incremental live stream event onto a guest snapshot (returns a new snapshot object). */
export function applyGuestShareEvent(snapshot: GuestShareSnapshot, ev: GuestShareStreamEvent): GuestShareSnapshot {
	const turns = snapshot.turns.map((t) =>
		t.taskId === ev.taskId ? { ...t, entries: t.entries.map((e) => ({ ...e })), images: [...t.images] } : t,
	);
	let turn = turns.find((t) => t.taskId === ev.taskId);
	let running = snapshot.running;

	if (ev.kind === "started") {
		running = true;
		if (!turn) {
			turn = {
				taskId: ev.taskId,
				prompt: ev.prompt ?? "",
				at: ev.ts,
				status: "running",
				images: ev.images ? [...ev.images] : [],
				entries: [],
			};
			turns.push(turn);
		} else {
			turn.status = "running";
			if (ev.prompt !== undefined && !turn.prompt) turn.prompt = ev.prompt;
			if (ev.images?.length) turn.images = [...ev.images];
		}
		return { ...snapshot, running, turns };
	}

	if (!turn) {
		turn = {
			taskId: ev.taskId,
			prompt: ev.prompt ?? "",
			at: ev.ts,
			status: "running",
			images: ev.images ? [...ev.images] : [],
			entries: [],
		};
		turns.push(turn);
	}

	switch (ev.kind) {
		case "delta": {
			const text = ev.text ?? "";
			const last = turn.entries[turn.entries.length - 1];
			if (last && last.kind === "text") last.text = (last.text ?? "") + text;
			else turn.entries.push({ kind: "text", text });
			running = true;
			break;
		}
		case "thinking": {
			const text = ev.text ?? "";
			const last = turn.entries[turn.entries.length - 1];
			if (last && last.kind === "thinking") last.text = (last.text ?? "") + text;
			else turn.entries.push({ kind: "thinking", text });
			running = true;
			break;
		}
		case "tool": {
			turn.entries.push({
				kind: "tool",
				tool: ev.tool ?? "",
				subject: ev.subject,
			});
			running = true;
			break;
		}
		case "tool_done": {
			let target: GuestShareEntry | undefined;
			for (let i = turn.entries.length - 1; i >= 0; i--) {
				const e = turn.entries[i];
				if (e.kind === "tool" && e.ok === undefined && (!ev.tool || e.tool === ev.tool)) {
					target = e;
					break;
				}
			}
			if (target) {
				target.ok = ev.ok ?? true;
				target.ms = ev.ms;
				if (ev.result !== undefined) target.result = ev.result;
				if (ev.images?.length) target.images = [...ev.images];
			} else {
				turn.entries.push({
					kind: "tool",
					tool: ev.tool ?? "",
					subject: ev.subject,
					ok: ev.ok ?? true,
					ms: ev.ms,
					result: ev.result,
					images: ev.images ? [...ev.images] : undefined,
				});
			}
			break;
		}
		case "message": {
			if (ev.text) {
				const last = turn.entries[turn.entries.length - 1];
				if (last && last.kind === "text") last.text = ev.text;
				else turn.entries.push({ kind: "text", text: ev.text });
			}
			break;
		}
		case "done": {
			turn.status = "done";
			if (ev.text !== undefined) turn.answer = ev.text;
			running = turns.some((t) => t.status === "running" || t.status === "queued");
			break;
		}
		case "failed": {
			turn.status = "failed";
			turn.error = ev.error ?? "Failed";
			running = turns.some((t) => t.status === "running" || t.status === "queued");
			break;
		}
		case "cancelled": {
			turn.status = "cancelled";
			running = turns.some((t) => t.status === "running" || t.status === "queued");
			break;
		}
	}

	return { ...snapshot, running, turns };
}
