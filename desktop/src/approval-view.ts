// Pure, DOM-free helpers for turning an Approval into a short headline, compact facts, an
// optional command/code block, and a collapsible secondary block. Used by ApprovalDialog,
// Conversation's inline ApprovalCard, and tests.
import type { Approval, ApprovalDetails, ApprovalFact } from "./api.ts";
import { agentName } from "./agent-names.ts";

const SHORT_MAX = 140;

const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Returns structured display details for an approval. Uses daemon-provided `req.details` when
 * present; otherwise parses legacy/plain `req.summary` strings cleanly so nothing renders as an
 * unreadable monospace blob.
 */
export function resolveApprovalDetails(req: Pick<Approval, "tool" | "summary" | "details">): ApprovalDetails {
	if (req.details) return req.details;
	const raw = String(req.summary ?? "").trim();
	if (!raw) return { headline: req.tool };

	// Legacy bash summaries: "echo hello" or "bash: rm -rf build\n{\"command\":\"rm -rf build\"}".
	if (req.tool === "bash") {
		const lines = raw.split(/\r?\n/);
		const first = lines[0].replace(/^bash:\s*/, "");
		if (lines.length === 1) return { headline: "Run shell command", code: first };
		if (lines.length === 2 && lines[1].trim().startsWith("{")) {
			try {
				const parsed = JSON.parse(lines[1]) as { command?: unknown };
				if (typeof parsed.command === "string") return { headline: "Run shell command", code: parsed.command };
			} catch {
				// Fall through to general parsing.
			}
		}
	}

	// Pull out a trailing long labeled section ("Note:", "Instructions:", "Task:") into `more`.
	const sectionRe = /\n(Note|Instructions|Task):\s*\n?([\s\S]+)$/i;
	let body = raw;
	let more: ApprovalDetails["more"];
	const sec = sectionRe.exec(raw);
	if (sec) {
		const secLabel = capitalize(sec[1].toLowerCase());
		const secText = sec[2].trim();
		if (secText.includes("\n") || secText.length > SHORT_MAX) {
			more = { label: secLabel === "Note" ? "Wake-up note" : secLabel, text: secText };
			body = raw.slice(0, sec.index).trim();
		}
	}

	const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	const headline = lines[0] ?? req.tool;
	const rest = lines.slice(1);
	const facts: ApprovalFact[] = [];
	const extra: string[] = [];

	for (const line of rest) {
		if (line.startsWith("{") && line.endsWith("}")) {
			try {
				const parsed = JSON.parse(line);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					const pretty = JSON.stringify(parsed, null, 2);
					if (!more) more = { label: "Arguments", text: pretty, mono: true };
					continue;
				}
			} catch {
				// Not valid JSON; treat as plain text.
			}
		}
		const kv = /^([A-Za-z][A-Za-z ]{1,18}):\s+(.+)$/.exec(line);
		if (kv) {
			const label = capitalize(kv[1].trim());
			const value = kv[2].trim();
			const mono = /^(url|path|file|command|endpoint|host|source|broker|folder|for)$/i.test(label);
			facts.push({ label, value, ...(mono ? { mono: true } : {}) });
		} else {
			extra.push(line);
		}
	}

	if (extra.length) {
		const joined = extra.join("\n");
		if (!more && (joined.includes("\n") || joined.length > SHORT_MAX)) {
			more = { label: "Details", text: joined };
		} else {
			for (const line of extra) facts.push({ label: facts.length ? "Also" : "Details", value: line });
		}
	}

	return { headline, ...(facts.length ? { facts } : {}), ...(more ? { more } : {}) };
}

/** What is asked, without the agent's own words: the command itself for bash. */
export function approvalHeadline(req: Pick<Approval, "tool" | "summary" | "details">): string {
	const d = resolveApprovalDetails(req);
	if (req.tool === "bash" && d.code) return d.code.replace(/\s+/g, " ").trim();
	return d.headline;
}

/** A request in one line, for where its card is not open: the agent's own sentence and whose it is, or else what is asked. */
export function approvalLine(req: Pick<Approval, "agent" | "tool" | "summary" | "details">): string {
	const { said } = resolveApprovalDetails(req);
	return (said ? `${agentName(req.agent)}: ${said}` : approvalHeadline(req)).replace(/\s+/g, " ").trim();
}

/** The heading of an open request. An agent's own sentence stands under it, and here it is said whose it is. */
export function approvalAsk(req: Pick<Approval, "agent" | "tool" | "summary" | "details">): string {
	const d = resolveApprovalDetails(req);
	return d.said ? `${agentName(req.agent)} says it wants to:` : d.does ? d.headline : approvalHeadline(req);
}

/** All that was asked, for a settled request that is opened: the command as it was written, or what was asked, and then its facts. */
export function approvalWhole(req: Pick<Approval, "tool" | "summary" | "details">): string {
	const d = resolveApprovalDetails(req);
	const rest = [...(d.facts ?? []).map((f) => `${f.label}: ${f.value}`), ...(d.more ? [d.more.text] : [])];
	// Shown where terminal colors are drawn: an escape in a command is seen, never obeyed.
	return [d.code ? `${d.code}${rest.length ? "\n" : ""}` : d.headline, ...rest].join("\n").replace(/\x1b/g, "␛");
}
