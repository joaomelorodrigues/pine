// What the Cleanup part of an agent's page and the Storage page say and read: the fields an agent has
// of its own, what a typed text means as a change, and sizes in words. No React and no store: the page
// draws with it and `test/cleanup-fields.test.ts` checks it.
import type { AgentDetail, Tidy } from "./api.ts";

export type CleanupKey = "conversationDays" | "archiveDays" | "ephemeralDays" | "runDays" | "scratchDays" | "cacheMb" | "trashDays" | "idleDays" | "receivedDays" | "designDays";

/** How a workspace is tidied, as the page offers it. */
export const TIDY: Array<{ value: Tidy; label: string; about: string }> = [
	{ value: "auto", label: "Automatic", about: "Cleans up without asking you first. Only files the agent says it no longer needs, and hasn't touched in a while, move to the trash." },
	{ value: "ask", label: "Ask me", about: "Shows you the list of files and waits for your OK first. If you aren't around to answer, nothing gets removed." },
	{ value: "off", label: "Off", about: "Turns off workspace tidying. Pine won't clean up files in this workspace." },
];

/** An agent's own numbers, in the order the page lists them. `zero` says what 0 does. */
export const CLEANUP_FIELDS: Array<{ key: CleanupKey; label: string; about: string; zero: string }> = [
	{ key: "conversationDays", label: "Delete unused conversations after (days)", about: "Counts from the last message in a conversation. Your main conversation, open tabs, and any conversations that are pinned, in a zone, on a schedule, or watching a source are always kept.", zero: "Set to 0 to keep them forever." },
	{ key: "archiveDays", label: "Delete archived conversations after (days)", about: "Deletes conversations placed in the Archive zone after this many days.", zero: "Set to 0 to keep archived conversations forever." },
	{ key: "ephemeralDays", label: "Trash ephemeral sessions after (days)", about: "Moves finished ephemeral sessions (_t... runs from fresh event subscriptions, schedules, or routes) into Pine's trash after this many days. They stay in trash until Empty trash after expires.", zero: "Set to 0 to leave them until the event log expires." },
	{ key: "runDays", label: "Keep sub-agent history for (days)", about: "How long to keep the step-by-step logs of helper tasks (sub-agents and handed-off work). Their final answers always stay in the conversation.", zero: "Set to 0 to keep these logs as long as the conversation exists." },
	{ key: "scratchDays", label: "Delete temp files after (days)", about: "Deletes files in the agent's temporary folder this many days after they were last changed. Output from a background command that's still running is never deleted.", zero: "Set to 0 to keep temp files forever." },
	{ key: "cacheMb", label: "Cache size limit (MB)", about: "Max space for saved downloads (the cache from tools like npm or pip that can be downloaded again). Once it goes over this limit, the oldest saved downloads are deleted first.", zero: "Set to 0 for no limit." },
	{ key: "idleDays", label: "Unused for at least (days)", about: "When automatic tidying is on, a file must go this many days without being changed, opened, or mentioned by the agent before it can move to the trash.", zero: "Set to 0 to skip the wait." },
	{ key: "trashDays", label: "Empty trash after (days)", about: "Tidied workspace files and trashed ephemeral sessions wait in Pine's trash (~/.pine/trash/<agent>) this many days before being deleted for good. You can still inspect or put them back in Settings > Storage until then.", zero: "Set to 0 to delete them right away." },
	{ key: "receivedDays", label: "Delete received files after (days)", about: "Deletes files that arrived through the agent's connected sources, like email attachments or photos sent on Telegram, after this many days.", zero: "Set to 0 to keep them forever." },
	{ key: "designDays", label: "Delete unused designs after (days)", about: "Deletes design workspaces in the agent's designs folder (agents/<agent>/designs) this many days after they were last modified. Workspaces currently open in a tab are kept.", zero: "Set to 0 to keep designs forever." },
];

/** The most each takes, as pine checks it. */
const MOST: Record<CleanupKey, number> = { conversationDays: 3650, archiveDays: 3650, ephemeralDays: 3650, runDays: 3650, scratchDays: 3650, cacheMb: 1_000_000, trashDays: 365, idleDays: 3650, receivedDays: 3650, designDays: 3650 };

export type Cleanup = NonNullable<AgentDetail["cleanup"]>;

/**
 * What a typed number means for one of an agent's fields. Empty is "use the setting for all agents".
 * `value` is what goes into the change (undefined: nothing to change, it is as it was); `invalid` says
 * the text is no number the field takes.
 */
/** Matches pine's `sweepFolder` rule: relative workspace path, forward slashes, no `.`, `..`, `\`, or > 200 chars. */
function validWorkspacePath(raw: string): string | undefined {
	if (!raw || raw.includes("\\") || raw.includes("\0")) return undefined;
	const clean = raw.trim().replace(/^\/+|\/+$/g, "");
	if (!clean || clean.length > 200) return undefined;
	const parts = clean.split("/");
	if (parts.some((p) => !p || p === "." || p === "..")) return undefined;
	return clean;
}

export function numberChange(key: CleanupKey, text: string, own: number | undefined): { value?: number | "default"; invalid?: true } {
	const t = text.trim();
	if (t === "") return own === undefined ? {} : { value: "default" };
	const n = Number(t);
	if (!/^\d+$/.test(t) || !(n >= 0 && n <= MOST[key])) return { invalid: true };
	return n === own ? {} : { value: n };
}

/** The folders swept by age as the page writes them: "audio: 2, exports: 14". */
export const foldersText = (folders: Record<string, number>): string => Object.entries(folders).map(([name, days]) => `${name}: ${days}`).join(", ");

/** What was typed as folders and days, or undefined when a part of it is neither. */
export function readFolders(text: string): Record<string, number> | undefined {
	const out: Record<string, number> = {};
	for (const part of text.split(",").map((p) => p.trim()).filter(Boolean)) {
		const m = /^(.+?)\s*[:=]\s*(\d+)$/.exec(part);
		const name = m ? validWorkspacePath(m[1]) : undefined;
		const days = m ? Number(m[2]) : 0;
		if (!m || !name || !(Number.isInteger(days) && days > 0 && days <= 3650)) return undefined;
		out[name] = days;
	}
	return out;
}

/** What typed folders mean as a change: the whole new list, or nothing when it is the list as it was. */
export function foldersChange(text: string, own: Record<string, number>): { value?: Record<string, number>; invalid?: true } {
	const read = readFolders(text);
	if (!read) return { invalid: true };
	const same = Object.keys(read).length === Object.keys(own).length && Object.entries(read).every(([name, days]) => own[name] === days);
	return same ? {} : { value: read };
}

/** What typed protected paths mean as a change: the whole new list, or nothing when it is the list as it was. */
export function protectChange(text: string, own: string[]): { value?: string[]; invalid?: true } {
	const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
	const list: string[] = [];
	for (const raw of parts) {
		const clean = validWorkspacePath(raw);
		if (!clean) return { invalid: true };
		if (!list.includes(clean)) list.push(clean);
	}
	return list.length === own.length && list.every((p, i) => p === own[i]) ? {} : { value: list };
}

/** Summarize what `POST /storage/tidy` removed for the flash banner, or undefined when nothing went. */
export function tidySummary(done: Record<string, number | boolean>): string | undefined {
	const num = (k: string) => (typeof done[k] === "number" ? (done[k] as number) : 0);
	const bits = [
		num("conversations") && `${num("conversations")} conversation${num("conversations") === 1 ? "" : "s"}`,
		num("ephemeral") && `${num("ephemeral")} ephemeral session${num("ephemeral") === 1 ? "" : "s"} moved to trash`,
		num("runs") && `${num("runs")} sub-agent record${num("runs") === 1 ? "" : "s"}`,
		num("scratch") && `${num("scratch")} temp file${num("scratch") === 1 ? "" : "s"}`,
		num("caches") && `${sizeText(num("caches"))} of caches`,
		num("folders") && `${num("folders")} swept file${num("folders") === 1 ? "" : "s"}`,
		num("trash") && `${num("trash")} trashed item${num("trash") === 1 ? "" : "s"}`,
		num("designs") && `${num("designs")} design workspace${num("designs") === 1 ? "" : "s"}`,
		num("sources") && `${num("sources")} received file${num("sources") === 1 ? "" : "s"}`,
		num("worktrees") && `${num("worktrees")} worktree${num("worktrees") === 1 ? "" : "s"}`,
		num("events") && `${num("events")} old event${num("events") === 1 ? "" : "s"}`,
		num("media") && `${num("media")} tool picture${num("media") === 1 ? "" : "s"}`,
		done.logRolled === true && "rolled log",
	].filter(Boolean);
	return bits.length ? `Cleaned up: ${bits.join(", ")}.` : undefined;
}

/** "3.2 GB", "410 MB", "12 KB": a size for a person to read. Nothing under a kilobyte is told apart. */
export function sizeText(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
	if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
	if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
	return bytes > 0 ? "under 1 KB" : "empty";
}
