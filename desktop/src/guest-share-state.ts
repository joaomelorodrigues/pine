// Pure incremental reducer for live guest shared-conversation events.
import type { GuestShareEntry, GuestShareSnapshot, GuestShareStreamEvent } from "./bridge.ts";

/** Apply one incremental live stream event onto a guest snapshot (returns a new snapshot object). */
export function applyGuestShareEvent(snapshot: GuestShareSnapshot, ev: GuestShareStreamEvent): GuestShareSnapshot {
	const turns = snapshot.turns.map((t) =>
		t.taskId === ev.taskId
			? {
					...t,
					entries: t.entries.map((e) => ({ ...e })),
					images: [...t.images],
					...(t.answerImages ? { answerImages: [...t.answerImages] } : {}),
					...(t.artifacts ? { artifacts: [...t.artifacts] } : {}),
				}
			: t,
	);
	let turn = turns.find((t) => t.taskId === ev.taskId);
	let running = snapshot.running;

	if (ev.kind === "guest_message" || ev.kind === "room_message" || ev.kind === "join_event" || ev.kind === "notice") {
		if (!turn) {
			turns.push({
				taskId: ev.taskId,
				kind: ev.kind === "guest_message" ? "guest" : ev.kind === "room_message" ? "room" : ev.kind === "join_event" ? "join" : "notice",
				prompt: ev.prompt ?? "",
				at: ev.ts,
				status: "done",
				images: ev.images ? [...ev.images] : [],
				entries: [],
				...(ev.participant ? { participant: ev.participant } : {}),
				...(ev.joinEvent ? { joinEvent: ev.joinEvent } : {}),
				...(ev.notice ? { notice: ev.notice } : {}),
			});
		}
		return { ...snapshot, running, turns };
	}

	if (ev.kind === "started") {
		running = !ev.silentStart;
		if (!turn) {
			turn = {
				taskId: ev.taskId,
				prompt: ev.prompt ?? "",
				at: ev.ts,
				status: "running",
				images: ev.images ? [...ev.images] : [],
				entries: [],
				...(ev.responder ? { responder: ev.responder } : {}),
				...(ev.silentStart ? { silentStart: true } : {}),
			};
			turns.push(turn);
		} else {
			turn.status = "running";
			if (ev.prompt !== undefined && !turn.prompt) turn.prompt = ev.prompt;
			if (ev.images?.length) turn.images = [...ev.images];
			if (ev.responder && !turn.responder) turn.responder = ev.responder;
			if (ev.silentStart) turn.silentStart = true;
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
			turn.silentStart = undefined;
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
			if (!turn.silentStart) running = true;
			break;
		}
		case "tool": {
			turn.silentStart = undefined;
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
			turn.silentStart = undefined;
			turn.status = "done";
			if (ev.text !== undefined) turn.answer = ev.text;
			if (ev.answerImages?.length) turn.answerImages = [...ev.answerImages];
			if (ev.artifacts?.length) turn.artifacts = [...ev.artifacts];
			if (ev.responder && !turn.responder) turn.responder = ev.responder;
			running = turns.some((t) => (t.status === "running" || t.status === "queued") && !t.silentStart);
			break;
		}
		case "failed": {
			turn.silentStart = undefined;
			turn.status = "failed";
			turn.error = ev.error ?? "Failed";
			running = turns.some((t) => (t.status === "running" || t.status === "queued") && !t.silentStart);
			break;
		}
		case "cancelled": {
			turn.silentStart = undefined;
			turn.status = "cancelled";
			running = turns.some((t) => (t.status === "running" || t.status === "queued") && !t.silentStart);
			break;
		}
	}

	return { ...snapshot, running, turns };
}
