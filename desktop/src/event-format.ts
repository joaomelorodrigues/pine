import type { ChatParticipantMeta } from "../../src/live-links.ts";
import { eventBody, oneLine, short, tilde } from "./text.ts";

/** Format a shared-chat participant join marker into `EventRow` (`pine: true`) props. */
export function formatJoinNotice(p: ChatParticipantMeta): { label: string; body: string; meta: string[] } {
	if (p.kind === "remote-agent") {
		return {
			label: "share: agent joined",
			body: p.hostName ? `${p.name} (${p.hostName}'s agent)` : p.name,
			meta: ["sandboxed"],
		};
	}
	return {
		label: "share: peer joined",
		body: p.name,
		meta: [p.role === "collaborator" ? "collaborator" : p.role === "viewer" ? "view only" : "can chat"],
	};
}

/** One field shown in the expanded Details view of a structured event. */
export interface EventField {
	key: string;
	label: string;
	value: string;
	mono?: boolean;
}

/** One record (or one element of a homogeneous array such as `flows`) shown in Details. */
export interface EventGroup {
	title?: string;
	fields: EventField[];
}

/** Everything the conversation UI needs to render a compact, foldable event row. */
export interface FormattedEvent {
	/** Short source/event title (without redundant `source/<name>@<agent>/message` topic noise). */
	title: string;
	/** Full topic if one was stripped from the label or prompt frame, shown inside the expanded drawer. */
	topic?: string;
	/** Human-readable 1-line preview shown next to the title on the collapsed TraceLine. */
	summary: string;
	/** Quiet trailing metadata (counts, expiry, exit status, "steered") for TraceDescription. */
	meta: string[];
	/** Whether the row has extra detail behind the fold; short single-line events stay flat with no chevron. */
	expandable: boolean;
	/** Structured key/value groups when the body is JSON (or truncated JSON). */
	groups?: EventGroup[];
	/** Pretty-printed JSON (when JSON) or cleaned full text (when plain text), for raw view / copy. */
	raw: string;
	/** True when `raw` is JSON so the drawer offers a Details / JSON toggle. */
	isJson: boolean;
}

const GENERIC_TOPICS = new Set(["message", "event", "events", "data", "tick", "update", "default", "notify"]);
const ENVELOPE_KEYS = new Set(["value", "payload", "data", "body", "event", "message", "detail", "details"]);
const MONO_KEYS = new Set(["proc", "process", "cmd", "command", "path", "file", "filename", "target", "host", "hostname", "ip", "addr", "address", "url", "uri", "id", "flowid", "sig", "signature", "sha", "hash", "commit", "branch", "repo", "pid", "port", "topic", "channel"]);
const FIELD_LABELS: Record<string, string> = {
	proc: "Process",
	process: "Process",
	cmd: "Command",
	command: "Command",
	target: "Target",
	dest: "Target",
	destination: "Target",
	ip: "IP",
	proto: "Protocol",
	protocol: "Protocol",
	count: "Count",
	expiresinsec: "Expires",
	expires: "Expires",
	sig: "Signature",
	signature: "Signature",
	parent: "Parent",
	path: "Path",
	id: "ID",
	from: "From",
	to: "To",
	subject: "Subject",
	title: "Title",
	status: "Status",
	error: "Error",
	url: "URL",
	host: "Host",
	port: "Port",
	pid: "PID",
};
const FIELD_ORDER = [
	"summary",
	"title",
	"subject",
	"message",
	"text",
	"from",
	"sender",
	"author",
	"proc",
	"process",
	"app",
	"target",
	"dest",
	"destination",
	"host",
	"url",
	"ip",
	"proto",
	"protocol",
	"status",
	"action",
	"event",
	"count",
	"expiresinsec",
	"sig",
	"signature",
	"parent",
	"path",
	"file",
	"cmd",
	"command",
	"error",
	"id",
];
const LOW_SIGNAL_KEYS = new Set(["id", "ts", "timestamp", "time", "created", "createdat", "updatedat", "expiresinsec", "proto", "protocol", "count", "version", "type"]);
const SUMMARY_KEYS = ["summary", "headline", "title", "subject", "message", "text"];
const SHORT_PLAIN_LIMIT = 100;

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

function cleanLabel(rawLabel: string, rawBody: string, steered?: boolean): { title: string; topic?: string; steered: boolean } {
	let label = rawLabel.trim();
	let isSteered = Boolean(steered);
	let topic: string | undefined;

	// Legacy steered tasks stored `label: "steered into #<id>"` before the real event label was preserved.
	if (/^steered into #\d+$/i.test(label)) {
		isSteered = true;
		label = "";
	}

	// Recover a topic if the body still carried an `Event <topic>:` line (or `[event on <topic> ...]`).
	const fromEventLine = /^Event ([^\s:]+):/.exec(rawBody.trim());
	if (fromEventLine) topic = fromEventLine[1];
	const fromGuardLine = /\[event on ([^\s\]]+)/.exec(rawBody);
	if (!topic && fromGuardLine) topic = fromGuardLine[1];

	// Subscription labels look like `snatch_alerts: source/snatch_alerts@snatch/message` or `scans: source/scans/added`.
	const subMatch = /^([^:]+):\s*(source\/.+)$/.exec(label);
	if (subMatch) {
		const [, name, fullTopic] = subMatch;
		topic = fullTopic;
		const parts = fullTopic.split("/");
		const last = parts.at(-1) ?? "";
		const title = last && !GENERIC_TOPICS.has(last.toLowerCase()) ? `${name.trim()} · ${last}` : name.trim();
		return { title, topic, steered: isSteered };
	}

	if (!label && topic) {
		const m = /^source\/([^/@]+)(?:@[^/]+)?(?:\/(.+))?$/.exec(topic);
		if (m) {
			const [, name, sub] = m;
			const title = sub && !GENERIC_TOPICS.has(sub.toLowerCase()) ? `${name} · ${sub}` : name;
			return { title, topic, steered: isSteered };
		}
		return { title: topic, topic, steered: isSteered };
	}

	return { title: label || "event", topic, steered: isSteered };
}

function fieldLabel(key: string): string {
	const lower = key.toLowerCase();
	if (Object.hasOwn(FIELD_LABELS, lower)) return FIELD_LABELS[lower];
	return key
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_-]+/g, " ")
		.replace(/^./, (c) => c.toUpperCase());
}

function formatScalar(key: string, value: unknown): { value: string; mono?: boolean } {
	const lower = key.toLowerCase();
	if (typeof value === "number" && (lower === "expiresinsec" || lower === "ttlsec" || lower === "timeoutsec")) {
		return { value: `${value}s` };
	}
	if (typeof value === "string") {
		const text = tilde(value);
		const looksMono = MONO_KEYS.has(lower) || /^(\/|~\/|https?:\/\/|[a-z0-9-]+\.[a-z]{2,}:\d+|\d{1,3}(?:\.\d{1,3}){3}|<pid:\d+>)/i.test(text);
		return { value: text, mono: looksMono || undefined };
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return { value: String(value), mono: MONO_KEYS.has(lower) || undefined };
	}
	if (value === null || value === undefined) return { value: "—" };
	if (Array.isArray(value)) {
		if (value.every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
			return { value: value.map((v) => tilde(String(v))).join(", ") };
		}
		return { value: `${value.length} items` };
	}
	return { value: short(oneLine(JSON.stringify(value)), 160), mono: true };
}

function sortedKeys(obj: JsonObject): string[] {
	const rank = (k: string) => {
		const i = FIELD_ORDER.indexOf(k.toLowerCase());
		return i >= 0 ? i : FIELD_ORDER.length;
	};
	return Object.keys(obj)
		.filter((k) => obj[k] !== undefined && obj[k] !== "")
		.sort((a, b) => rank(a) - rank(b));
}

function toFields(obj: JsonObject): EventField[] {
	return sortedKeys(obj).map((k) => ({
		key: k,
		label: fieldLabel(k),
		...formatScalar(k, obj[k]),
	}));
}

function strField(obj: JsonObject, keys: string[]): string | undefined {
	for (const k of keys) {
		const v = obj[k];
		if (typeof v === "string" && v.trim()) return tilde(oneLine(v));
	}
	return undefined;
}

function summarizeObject(obj: JsonObject): { summary: string; meta: string[] } {
	const meta: string[] = [];
	if (typeof obj.count === "number" && obj.count > 1) meta.push(`×${obj.count}`);
	if (typeof obj.expiresInSec === "number") meta.push(`${obj.expiresInSec}s`);

	// 1. Explicit human summary/title/subject/message field.
	const direct = strField(obj, SUMMARY_KEYS);
	const sender = strField(obj, ["from", "sender", "author"]);
	if (direct) {
		const text = sender && !direct.toLowerCase().includes(sender.toLowerCase()) ? `${sender}: ${direct}` : direct;
		return { summary: short(text, 110), meta };
	}

	// 2. Process / connection flow pattern (e.g. Snatch Smart Guard alerts).
	const proc = strField(obj, ["proc", "process", "app"]);
	const target = strField(obj, ["target", "dest", "destination", "host", "url", "ip"]);
	if (proc && target) {
		return { summary: short(`${proc} → ${target}`, 110), meta };
	}

	// 3. File / path change pattern.
	const file = strField(obj, ["path", "file", "filename"]);
	const action = strField(obj, ["action", "event", "change", "status"]);
	if (file) {
		return { summary: short(action ? `${file} (${action})` : file, 110), meta };
	}

	// 4. Generic fallback: top 2–3 informative scalar fields.
	const keys = sortedKeys(obj);
	const informative = keys.filter((k) => !LOW_SIGNAL_KEYS.has(k.toLowerCase()) && !isObject(obj[k]) && !Array.isArray(obj[k]));
	const picked = (informative.length ? informative : keys).slice(0, 3);
	const parts = picked.map((k) => {
		const val = short(oneLine(formatScalar(k, obj[k]).value), 48);
		return `${k}: ${val}`;
	});
	return { summary: short(parts.join(" · "), 110), meta };
}

/** Unwrap redundant single-key envelopes like `{ value: { ... } }` or `{ data: ... }`. */
function unwrapEnvelope(value: unknown): unknown {
	let cur = value;
	for (let depth = 0; depth < 3; depth++) {
		if (!isObject(cur)) break;
		const keys = Object.keys(cur);
		if (keys.length === 1 && ENVELOPE_KEYS.has(keys[0].toLowerCase()) && (isObject(cur[keys[0]]) || Array.isArray(cur[keys[0]]))) {
			cur = cur[keys[0]];
		} else break;
	}
	return cur;
}

/** Best-effort field extraction when a live JSON event was truncated mid-stream (e.g. at 2000 chars). */
function parseTruncatedJson(text: string): JsonObject | undefined {
	if (!/^\s*[\[{]/.test(text)) return undefined;
	const found: JsonObject = Object.create(null);
	const re = /"([A-Za-z0-9_.-]{1,40})"\s*:\s*(?:"((?:\\.|[^"\\])*)"|(-?\d+(?:\.\d+)?)|true|false)/g;
	let m: RegExpExecArray | null;
	let count = 0;
	while ((m = re.exec(text)) !== null && count < 24) {
		const [, key, str, num] = m;
		if (ENVELOPE_KEYS.has(key.toLowerCase()) || key in found) continue;
		if (str !== undefined) {
			try {
				found[key] = JSON.parse(`"${str}"`);
			} catch {
				found[key] = str;
			}
		} else if (num !== undefined) {
			found[key] = Number(num);
		} else {
			found[key] = m[0].endsWith("true");
		}
		count++;
	}
	return count > 0 ? found : undefined;
}

function singular(name: string): string {
	return name.endsWith("s") && name.length > 2 ? name.slice(0, -1) : name;
}

function formatJson(parsed: unknown, rawText: string, title: string, topic: string | undefined, steered: boolean): FormattedEvent {
	const unwrapped = unwrapEnvelope(parsed);
	let pretty = rawText;
	try {
		pretty = JSON.stringify(parsed, null, 2);
	} catch {}

	// Single-key wrapper around an array of objects, e.g. `{ flows: [...] }`.
	if (isObject(unwrapped)) {
		const keys = Object.keys(unwrapped);
		if (keys.length === 1 && Array.isArray(unwrapped[keys[0]])) {
			const arr = unwrapped[keys[0]] as unknown[];
			const key = keys[0];
			if (arr.length === 0) {
				return { title, topic, summary: `no ${key}`, meta: steered ? ["steered"] : [], expandable: false, raw: pretty, isJson: true };
			}
			if (arr.every(isObject)) {
				const first = summarizeObject(arr[0]);
				const meta = [...(arr.length > 1 ? [`${arr.length} ${key}`] : []), ...first.meta, ...(steered ? ["steered"] : [])];
				const itemName = singular(key);
				const groups: EventGroup[] = arr.map((item, i) => ({
					title: arr.length > 1 ? `${itemName} ${i + 1}` : undefined,
					fields: toFields(item),
				}));
				return { title, topic, summary: first.summary, meta, expandable: true, groups, raw: pretty, isJson: true };
			}
		}

		const { summary, meta } = summarizeObject(unwrapped);
		const fields = toFields(unwrapped);
		return {
			title,
			topic,
			summary,
			meta: [...meta, ...(steered ? ["steered"] : [])],
			expandable: fields.length > 1 || pretty.length > SHORT_PLAIN_LIMIT,
			groups: fields.length ? [{ fields }] : undefined,
			raw: pretty,
			isJson: true,
		};
	}

	if (Array.isArray(unwrapped) && unwrapped.length > 0 && unwrapped.every(isObject)) {
		const first = summarizeObject(unwrapped[0]);
		const meta = [...(unwrapped.length > 1 ? [`${unwrapped.length} items`] : []), ...first.meta, ...(steered ? ["steered"] : [])];
		const groups: EventGroup[] = unwrapped.map((item, i) => ({
			title: unwrapped.length > 1 ? `item ${i + 1}` : undefined,
			fields: toFields(item),
		}));
		return { title, topic, summary: first.summary, meta, expandable: true, groups, raw: pretty, isJson: true };
	}

	const summary = short(oneLine(tilde(String(unwrapped ?? ""))), 110);
	return { title, topic, summary, meta: steered ? ["steered"] : [], expandable: pretty.includes("\n") || pretty.length > SHORT_PLAIN_LIMIT, raw: pretty, isJson: true };
}

function formatPlainText(cleaned: string, title: string, topic: string | undefined, steered: boolean): FormattedEvent {
	const text = cleaned.trim();
	const meta: string[] = [];

	// Terminal / background command report (`Command: ...\nHow it went: ... (exit code 0).`).
	const cmd = /^Command:\s*(.+)$/m.exec(text);
	if (cmd) {
		const exit = /exit code (\d+)/i.exec(text);
		const dur = /after (\d+\s*[a-z]+)/i.exec(text);
		if (exit) meta.push(`exit ${exit[1]}`);
		if (dur) meta.push(dur[1].replace(/\s+/g, ""));
		if (steered) meta.push("steered");
		return {
			title,
			topic,
			summary: short(oneLine(tilde(cmd[1])), 110),
			meta,
			expandable: text.includes("\n") || text.length > SHORT_PLAIN_LIMIT,
			raw: tilde(text),
			isJson: false,
		};
	}

	// Batched event bursts (`N events, from HH:MM:SS to HH:MM:SS, oldest first.`).
	const batch = /^(\d+ events, from [^\n.]+)/.exec(text);
	if (batch) {
		if (steered) meta.push("steered");
		return {
			title,
			topic,
			summary: short(batch[1], 110),
			meta,
			expandable: true,
			raw: tilde(text),
			isJson: false,
		};
	}

	if (steered) meta.push("steered");
	const newline = text.indexOf("\n");
	const firstLine = newline < 0 ? text : text.slice(0, newline).trimEnd();
	const expandable = newline >= 0 || firstLine.length > SHORT_PLAIN_LIMIT;
	return {
		title,
		topic,
		summary: short(tilde(firstLine), 110),
		meta,
		expandable,
		raw: tilde(text),
		isJson: false,
	};
}

/** Parse a raw event label + body into a clean, human-readable, foldable representation. */
export function formatEvent(label: string, body: string, steered?: boolean): FormattedEvent {
	const cleaned = eventBody(body).trim();
	const header = cleanLabel(label, body, steered);

	if (!cleaned) {
		return {
			title: header.title,
			topic: header.topic,
			summary: "",
			meta: header.steered ? ["steered"] : [],
			expandable: false,
			raw: "",
			isJson: false,
		};
	}

	if (/^[\[{]/.test(cleaned)) {
		try {
			const parsed: unknown = JSON.parse(cleaned);
			return formatJson(parsed, cleaned, header.title, header.topic, header.steered);
		} catch {
			const partial = parseTruncatedJson(cleaned);
			if (partial) {
				const { summary, meta } = summarizeObject(partial);
				const fields = toFields(partial);
				return {
					title: header.title,
					topic: header.topic,
					summary,
					meta: [...meta, ...(header.steered ? ["steered"] : [])],
					expandable: true,
					groups: [{ fields }],
					raw: cleaned,
					isJson: true,
				};
			}
		}
	}

	return formatPlainText(cleaned, header.title, header.topic, header.steered);
}
