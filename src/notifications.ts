// Shared notification formatting and sanitization for desktop OS notifications and mobile push.
// Pure TypeScript with no Node, Electron, or DOM runtime dependencies so daemon, desktop main,
// renderer, mobile bridge, and tests can share one source of truth.

/** An action button shown on an OS notification (plain approvals only). */
export interface NotifyAction {
	/** Short button label shown in the OS notification. */
	label: string;
	/** Decision sent to the daemon when clicked. */
	allow: boolean;
	/** Remember the approval for this conversation ("Always here"). */
	always?: boolean;
}

/** Optional metadata passed alongside a notification title and body. */
export interface NotifyOptions {
	/** Secondary line: native subtitle on macOS/iOS, folded onto the first body line on Windows/Linux. */
	subtitle?: string;
	/** Stable identifier (e.g. "approval:<id>") for deduplication and dismissal once resolved. */
	id?: string;
	/** Conversation/group identifier for Notification Center / Action Center / Android grouping. */
	groupId?: string;
	/** Safety warning kept visible on every platform (e.g. "Critical", "After outside content"). */
	warning?: string;
	/** Daemon approval id when the notification belongs to a pending approval request. */
	approvalId?: string;
	/** Action buttons for plain approvals. Ignored unless the approval is pending on the daemon. */
	actions?: NotifyAction[];
}

/** Minimal approval shape needed to format a notification. */
export interface ApprovalNotificationInput {
	id: string;
	agent: string;
	tool: string;
	summary: string;
	details?: { headline?: string; code?: string };
	why?: string;
	critical?: boolean;
	tainted?: boolean;
	remember?: string;
	holds?: string;
	inputs?: Array<{ name: string; label?: string; secret?: boolean }>;
	choices?: string[];
}

/** Minimal question shape needed to format a notification. */
export interface QuestionNotificationInput {
	header?: string;
	question?: string;
	options?: Array<{ label: string; description?: string }>;
	multiSelect?: boolean;
}

/** Formatted notification ready for desktop `bridge.notify(...)` or mobile push payloads. */
export interface FormattedNotification {
	title: string;
	body: string;
	options: NotifyOptions;
}

// Control characters (C0/C1) and Unicode bidi/directionality marks that could spoof notification text.
const BIDI_OR_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]/g;

/** Strips control and bidi characters, collapses whitespace to one line, and truncates cleanly. */
export function cleanText(raw: string, max: number): string {
	const cleaned = String(raw ?? "")
		.replace(BIDI_OR_CONTROL, "")
		.replace(/\s+/g, " ")
		.trim();
	if (max <= 0) return "";
	if (cleaned.length <= max) return cleaned;
	if (max === 1) return "…";
	return `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

/** Turns markdown prose into a short, readable plain-text notification snippet. */
export function plainSnippet(markdown: string, max = 200): string {
	let text = String(markdown ?? "");
	if (!text.trim()) return "";
	// Fold <details> blocks down to their <summary> text (or drop if none).
	text = text.replace(/<details\b[^>]*>\s*(?:<summary\b[^>]*>([\s\S]*?)<\/summary>)?[\s\S]*?<\/details>/gi, (_m, summary) => (summary ? ` ${summary} ` : " "));
	// Check whether prose exists outside fenced code blocks.
	const fenceRe = /(^|\n)[ \t]*(?:```|~~~)[^\n]*\n([\s\S]*?)\n?[ \t]*(?:```|~~~)[ \t]*(?=\n|$)/g;
	const withoutFences = text.replace(fenceRe, " ").trim();
	if (withoutFences) {
		text = text.replace(fenceRe, " [code] ");
	} else {
		// Entire message is a code block: surface its contents instead of "[code]".
		text = text.replace(fenceRe, (_m, _lead, body) => ` ${String(body ?? "")} `);
	}
	// Markdown images -> alt text; markdown links -> link label.
	text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
	text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
	// Strip HTML tags left behind.
	text = text.replace(/<[^>]+>/g, " ");
	// Strip block prefixes per line (headings, blockquotes, list markers, rules).
	text = text
		.split(/\r?\n/)
		.map((line) =>
			line
				.replace(/^\s*[-*_]{3,}\s*$/, "")
				.replace(/^\s*#{1,6}\s+/, "")
				.replace(/^\s*>\s?/, "")
				.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""),
		)
		.join(" ");
	// Strip inline code and emphasis markers.
	text = text
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/~~([^~]+)~~/g, "$1")
		.replace(/\*([^*\n]+)\*/g, "$1");
	return cleanText(text, max);
}

const SUMMARY_FIELDS = ["command", "path", "url", "query", "source", "name", "text", "prompt", "target", "file", "action"] as const;

/** Extracts a concise, human-readable summary from a daemon approval's `summary` field. */
export function approvalSummaryText(summary: string, tool?: string, max = 180): string {
	const lines = String(summary ?? "")
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (!lines.length) return "";
	const first = lines[0];
	const second = lines[1];
	if (second) {
		const note = /^(?:reason|note):\s*([\s\S]+)$/i.exec(second);
		if (note) return cleanText(`${first} — ${note[1]}`, max);
		// When line 1 is only the bare tool name (no subject), pull a readable hint from line 2.
		if (tool && first === tool) {
			if (second.startsWith("{")) {
				try {
					const parsed = JSON.parse(second) as Record<string, unknown>;
					if (parsed && typeof parsed === "object") {
						for (const key of SUMMARY_FIELDS) {
							const v = parsed[key];
							if (typeof v === "string" && v.trim()) return cleanText(`${first}: ${v}`, max);
						}
					}
				} catch {
					// Fall through to raw second line.
				}
			}
			return cleanText(`${first}: ${second}`, max);
		}
	}
	return cleanText(first, max);
}

/** Builds notification text and optional actions for an approval request or sign-in choice. */
export function formatApprovalNotification(req: ApprovalNotificationInput, contextTitle?: string): FormattedNotification {
	const agent = cleanText(req.agent, 40) || "Pine";
	const ctx = contextTitle ? cleanText(contextTitle, 48) : undefined;
	const structured = req.details?.headline ? (req.tool === "bash" && req.details.code ? cleanText(`bash: ${req.details.code}`, 180) : cleanText(req.details.headline, 180)) : "";
	const summary = structured || approvalSummaryText(req.summary, req.tool, 180);
	const id = `approval:${req.id}`;

	// Sign-in choice card: answered by picking an option in Pine.
	if (req.choices?.length) {
		return {
			title: `${agent} · Question`,
			body: summary || "Pick an option in Pine.",
			options: { id, approvalId: req.id, ...(ctx ? { subtitle: ctx } : {}) },
		};
	}

	// Approvals requiring typed values (secrets/tokens) or starting an interactive sign-in flow must open Pine.
	if (req.inputs?.length || req.tool === "sign_in") {
		return {
			title: `${agent} · Approval needed`,
			body: summary || "Open Pine to continue.",
			options: { id, approvalId: req.id, ...(ctx ? { subtitle: ctx } : {}) },
		};
	}

	const warning = req.critical && req.tainted ? "Critical · After outside content" : req.critical ? "Critical" : req.tainted ? "After outside content" : undefined;
	const subtitle = [warning, ctx].filter(Boolean).join(" · ") || undefined;
	const actions: NotifyAction[] = [{ label: req.holds ? "Allow" : "Allow once", allow: true }];
	// Never offer "Always here" directly on a toast for critical or tainted requests.
	if (req.remember && !req.critical && !req.tainted) actions.push({ label: "Always here", allow: true, always: true });
	actions.push({ label: "Deny", allow: false });

	return {
		title: req.critical ? `${agent} · Critical approval` : `${agent} · Approval needed`,
		body: summary || `${cleanText(req.tool, 40) || "Action"} needs your approval.`,
		options: {
			id,
			approvalId: req.id,
			...(subtitle ? { subtitle } : {}),
			...(warning ? { warning } : {}),
			actions,
		},
	};
}

/** Builds notification text for an agent's `question` tool call. */
export function formatQuestionNotification(agent: string, q: QuestionNotificationInput, contextTitle?: string): FormattedNotification {
	const who = cleanText(agent, 40) || "Pine";
	const header = q.header ? cleanText(q.header, 24) : "";
	const ctx = contextTitle ? cleanText(contextTitle, 48) : undefined;
	return {
		title: header ? `${who} asks · ${header}` : `${who} asks`,
		body: plainSnippet(q.question ?? "", 200) || "Has a question for you.",
		options: ctx ? { subtitle: ctx } : {},
	};
}

/** Returns up to 3 short single-select option labels suitable for inline notification choice buttons. */
export function questionQuickChoices(q: QuestionNotificationInput): string[] | undefined {
	if (q.multiSelect || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 3) return undefined;
	const labels = q.options.map((o) => cleanText(o?.label ?? "", 28)).filter(Boolean);
	return labels.length === q.options.length ? labels : undefined;
}

/** Builds notification text when an agent finishes a turn or stops with an error. */
export function formatDoneNotification(agent: string, status: string, text?: string, error?: string, contextTitle?: string): FormattedNotification {
	const who = cleanText(agent, 40) || "Pine";
	const ctx = contextTitle ? cleanText(contextTitle, 48) : undefined;
	if (status === "done") {
		return {
			title: `${who} is done`,
			body: plainSnippet(text ?? "", 200) || "Finished working.",
			options: ctx ? { subtitle: ctx } : {},
		};
	}
	return {
		title: `${who} stopped with an error`,
		body: cleanText(error ?? "", 200) || "Stopped with an error.",
		options: ctx ? { subtitle: ctx } : {},
	};
}

/** What a schedule's event says of a run that comes late (src/timers.ts). */
export interface LateSchedule {
	name: string;
	/** When it was due. */
	due: number;
	why: "asleep" | "off";
	/** The conversation it wakes. Nothing for a schedule for all agents. */
	agent?: string;
	session?: string;
}

/** Reads a late run out of a `timer/#` event's payload. Nothing for one that is on time or wakes nobody. */
export function lateSchedule(payload: unknown): LateSchedule | undefined {
	const p = payload as { name?: unknown; scheduled?: unknown; late?: unknown; missed?: { why?: unknown; agent?: unknown; session?: unknown } } | null;
	if (!p || typeof p !== "object" || p.late !== true || typeof p.name !== "string" || !p.missed || typeof p.missed !== "object") return undefined;
	const due = Date.parse(String(p.scheduled));
	if (!Number.isFinite(due)) return undefined;
	const { why, agent, session } = p.missed;
	return { name: p.name, due, why: why === "off" ? "off" : "asleep", ...(typeof agent === "string" ? { agent, session: typeof session === "string" ? session : "main" } : {}) };
}

/** Builds notification text for a schedule that was missed and runs now. */
export function formatLateScheduleNotification(late: LateSchedule, now = Date.now()): FormattedNotification {
	const due = new Date(late.due);
	const time = due.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	const when = due.toDateString() === new Date(now).toDateString() ? time : `${due.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
	return {
		title: `Missed schedule: ${cleanText(late.name, 40)}`,
		body: `It was due at ${when}, but ${late.why === "off" ? "Pine wasn't running" : "this computer was asleep"}. Running it now.`,
		options: late.agent ? { subtitle: cleanText(late.agent, 40) } : {},
	};
}

/** Sanitizes and validates action buttons coming across IPC or wire envelopes. */
export function sanitizeActions(raw: unknown): NotifyAction[] {
	if (!Array.isArray(raw)) return [];
	const out: NotifyAction[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		if (typeof rec.label !== "string" || typeof rec.allow !== "boolean") continue;
		const label = cleanText(rec.label, 32);
		if (!label) continue;
		out.push({ label, allow: rec.allow, ...(rec.always === true ? { always: true } : {}) });
		if (out.length >= 3) break;
	}
	return out;
}
