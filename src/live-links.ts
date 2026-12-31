// Pure live-reference link parsing, participant attribution types, and `@` agent-mention helpers.
// Zero Node imports so both the daemon (`src/`) and renderers (`desktop/src/`, `web/`, `mobile/`) share it.

export type ShareRole = "viewer" | "interact" | "chat" | "collaborator";

/**
 * Optional standalone surface scope for a P2P share invite/grant.
 * When omitted (`undefined`), the share exposes the full conversation (chat + active panels).
 * When set, the daemon strictly confines the guest to that single surface with zero conversation leakage.
 */
export type ShareTarget =
	| { kind: "canvas"; canvasId: string }
	| { kind: "design"; workspace: string; scope: "session" | "agent" }
	| { kind: "board"; board: string; scope: "local" | "agent" };

export interface ParsedLiveShareLink {
	service: string;
	peerId: string;
	secret: string;
}

export interface GuestBroughtAgent {
	id: string;
	color?: string;
	initials?: string;
	description?: string;
	joinedAt?: number;
}

export interface RoomAgentInfo {
	id: string;
	/** Short `@` handle (`dev`), or `dev:paul` when two participants in the room share the same agent id. */
	handle: string;
	/** Always-unique owner-qualified `@` handle (`dev:paul`). */
	qualifiedHandle: string;
	owner: "host" | "guest";
	ownerName: string;
	/** Set when `owner === "guest"`. */
	grantId?: string;
	online: boolean;
	color?: string;
	initials?: string;
	description?: string;
}

export interface ChatParticipantMeta {
	kind: "host" | "guest" | "local-agent" | "remote-agent";
	name: string;
	/** Access role granted to a guest participant (`"viewer"`, `"chat"`, or `"collaborator"`). */
	role?: ShareRole;
	/** Agent id for local/remote agents. */
	agentId?: string;
	/** Remote host display name for remote agents or guest rooms. */
	hostName?: string;
	/** Grant id on the host (for guests or guest-brought agents). */
	shareId?: string;
	grantId?: string;
	color?: string;
	initials?: string;
	sandboxed?: boolean;
}

export type PromptTarget =
	| { kind: "room" }
	| { kind: "local-agent"; agent: string }
	| { kind: "guest-agent"; grantId: string; agent: string };

/** Ephemeral typing indicator in a shared room (auto-expires after a few seconds). */
export interface ShareTypingState {
	who: string;
	grantId?: string;
	active: boolean;
	ts: number;
}

/** Ephemeral read receipt for human chat in a shared room. */
export interface ShareSeenState {
	who: string;
	grantId?: string;
	taskId: number;
	ts: number;
}

/** Ephemeral working status for an invited local or remote room agent. */
export interface ShareAgentWorkingState {
	agent: string;
	ownerName?: string;
	grantId?: string;
	active: boolean;
	ts: number;
}

/** Ephemeral live cursor / presence entry on a shared Canvas or Design surface. */
export interface ShareCursorState {
	surface: "canvas" | "design";
	targetId: string;
	actorId: string;
	name: string;
	actorKind: "host" | "guest" | "agent";
	color: string;
	x?: number;
	y?: number;
	visible?: boolean;
	label?: string;
	data?: unknown;
	ts: number;
}

export type SharePresenceEvent =
	| ({ kind: "typing" } & ShareTypingState)
	| ({ kind: "seen" } & ShareSeenState)
	| ({ kind: "working" } & ShareAgentWorkingState)
	| ({ kind: "cursor" } & ShareCursorState);

/** Relative URL path prefix used inside markdown embeds `![alt](__pine_share__/<token>)` for P2P-safe room media (no URI scheme so rehype-sanitize keeps it without adding custom protocols). */
export const SHARE_MEDIA_PREFIX = "__pine_share__/";

/** Build sharp shared-room instructions for hot room agents (strict NO_REPLY default on ambient chatter; forced reply on @mention). */
export function formatHotRoomInstruction(opts: {
	myName: string;
	myOwner: string;
	roomTitle?: string;
	hostName: string;
	guests?: ReadonlyArray<string>;
	roomAgents?: ReadonlyArray<Pick<RoomAgentInfo, "id" | "handle" | "ownerName" | "description">>;
	ambient: boolean;
	speakerName?: string;
	directMention?: boolean;
	finalHop?: boolean;
}): string {
	const roomLabel = opts.roomTitle ? `"${opts.roomTitle}"` : "this shared chat";
	if (opts.directMention) {
		const otherHandles = (opts.roomAgents ?? [])
			.filter((a) => a.id.toLowerCase() !== opts.myName.toLowerCase() || a.ownerName !== opts.myOwner)
			.map((a) => `@${a.handle} (${a.ownerName}'s agent)`)
			.join(", ");
		const by = opts.speakerName ? ` by ${opts.speakerName}` : "";
		const othersNote = otherHandles
			? ` Other agents in room: ${otherHandles}. Only write @handle when you actually want that agent to take the next turn right now; use plain names without @ when just referring to them (and stop @-mentioning once finished).`
			: "";
		const capNote = opts.finalHop
			? " This is the last automatic agent hop for this exchange — wrap up without @-mentioning another agent."
			: "";
		return `[Shared room ${roomLabel} — you (${opts.myName}) were directly @-addressed${by}. Reply directly; do not return NO_REPLY.${othersNote}${capNote}]`;
	}
	const humans = [opts.hostName, ...(opts.guests ?? [])].filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);
	const roster = (opts.roomAgents ?? [])
		.map((a) => {
			const cleanDesc = a.description
				? a.description.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim().slice(0, 90)
				: "";
			return `${a.id} (${a.ownerName}'s agent${cleanDesc ? `: ${cleanDesc}` : ""})`;
		})
		.join("; ");
	const whoLine = opts.speakerName
		? `${opts.speakerName} sent a plain room message (nobody used @).`
		: "Plain room message (nobody used @).";
	return [
		`[Shared room ${roomLabel} — humans: ${humans.join(", ") || opts.hostName}${roster ? ` | agents in room: ${roster}` : ""}.`,
		`You are ${opts.myName} (${opts.myOwner}'s agent). ${whoLine}`,
		`STRICT SILENCE RULE — default to replying with EXACTLY "NO_REPLY":`,
		`- Reply with ONLY "NO_REPLY" if:`,
		`  1. Humans are talking to each other (greetings, reactions, jokes, coordination, testing, meta-chat).`,
		`  2. The message is directed at or following up with a DIFFERENT agent in the room (by name or topic).`,
		`  3. You have nothing concrete, specific, or directly requested to add.`,
		`- Speak ONLY if:`,
		`  1. Someone addresses you by name (even without @, e.g. "${opts.myName}" or a natural spelling of it), OR`,
		`  2. Someone is directly replying to / following up on YOUR immediately preceding message, OR`,
		`  3. Someone asks a direct question or task squarely in your specific specialty and no other agent in the room owns it better.`,
		`- Never narrate why you are staying quiet ("That wasn't for me", "Passing to X"). Stay completely silent with exact text: NO_REPLY.]`,
	].join("\n");
}

const PEER_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SHARE_SECRET_RE = /^[A-Za-z0-9_-]{22}$/;

/** Build the custom-scheme deep link (`pine://live#<service>.<peerId>.<secret>`) that opens a shared chat in the Pine app. */
export function liveShareAppUrl(service: string, peerId: string, secret: string): string {
	const u = new URL(service);
	const token = u.protocol === "http:" ? `http~${u.host}` : u.host;
	return `pine://live#${token}.${peerId}.${secret}`;
}

/**
 * Parse a Pine live-reference link in either unified web form (`https://<host>/#share=<peerId>.<secret>`)
 * or Pine scheme alias (`pine://live#<service>.<peerId>.<secret>`). Returns `null` if not a live share link.
 */
export function parseLiveShareLink(raw: string): ParsedLiveShareLink | null {
	const text = raw.trim();
	if (!text || /\s/.test(text)) return null;

	// Alias form: pine://live#<service>.<peerId>.<secret>
	if (text.toLowerCase().startsWith("pine://live#")) {
		const frag = text.slice("pine://live#".length);
		const lastDot = frag.lastIndexOf(".");
		if (lastDot <= 0) return null;
		const secret = frag.slice(lastDot + 1);
		const beforeSecret = frag.slice(0, lastDot);
		const peerDot = beforeSecret.lastIndexOf(".");
		if (peerDot <= 0) return null;
		const peerId = beforeSecret.slice(peerDot + 1);
		const serviceToken = beforeSecret.slice(0, peerDot);
		if (!PEER_ID_RE.test(peerId) || !SHARE_SECRET_RE.test(secret)) return null;
		if (!serviceToken || /[\s/\\?#]/.test(serviceToken)) return null;
		try {
			const serviceUrl = serviceToken.startsWith("http~")
				? new URL(`http://${serviceToken.slice(5)}`)
				: new URL(`https://${serviceToken}`);
			if (serviceUrl.protocol !== "https:" && serviceUrl.protocol !== "http:") return null;
			return { service: serviceUrl.origin, peerId, secret };
		} catch {
			return null;
		}
	}

	// Unified URL form: https://<service>/#share=<peerId>.<secret>
	if (!/^https?:\/\//i.test(text)) return null;
	try {
		const u = new URL(text);
		if (u.protocol !== "https:" && u.protocol !== "http:") return null;
		const hash = u.hash.startsWith("#") ? u.hash.slice(1) : u.hash;
		const match = /(?:^|&)share=([^&]+)/.exec(hash);
		if (!match) return null;
		const token = decodeURIComponent(match[1]);
		const dot = token.indexOf(".");
		if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;
		const peerId = token.slice(0, dot);
		const secret = token.slice(dot + 1);
		if (!PEER_ID_RE.test(peerId) || !SHARE_SECRET_RE.test(secret)) return null;
		return { service: u.origin, peerId, secret };
	} catch {
		return null;
	}
}

/** Turn a host or guest display name into a short handle qualifier (e.g. `"Paul's Mac"` -> `"paul-s-mac"`). */
export function slugifyOwner(name: string): string {
	const clean = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 24);
	return clean || "peer";
}

/**
 * Build a room's deduplicated agent roster with collision-aware `@` handles:
 * unique agent ids use `@<id>` (`@dev`), while collisions automatically qualify as `@<id>:<owner>`
 * (`@main:paul`, `@main:antoine`). `qualifiedHandle` is always accepted alongside `handle`.
 */
export function buildRoomAgents(
	entries: ReadonlyArray<{
		id: string;
		owner: "host" | "guest";
		ownerName: string;
		grantId?: string;
		online: boolean;
		color?: string;
		initials?: string;
		description?: string;
	}>,
): RoomAgentInfo[] {
	const counts = new Map<string, number>();
	for (const e of entries) {
		const k = e.id.toLowerCase();
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	const usedQualified = new Map<string, number>();
	return entries.map((e) => {
		const slug = slugifyOwner(e.ownerName);
		const baseQualified = `${e.id}:${slug}`;
		const seen = usedQualified.get(baseQualified.toLowerCase()) ?? 0;
		usedQualified.set(baseQualified.toLowerCase(), seen + 1);
		const qualifiedHandle = seen === 0 ? baseQualified : `${baseQualified}-${seen + 1}`;
		const duplicate = (counts.get(e.id.toLowerCase()) ?? 0) > 1;
		return {
			id: e.id,
			handle: duplicate ? qualifiedHandle : e.id,
			qualifiedHandle,
			owner: e.owner,
			ownerName: e.ownerName,
			...(e.grantId ? { grantId: e.grantId } : {}),
			online: e.online,
			...(e.color ? { color: e.color } : {}),
			...(e.initials ? { initials: e.initials } : {}),
			...(e.description ? { description: e.description } : {}),
		};
	});
}

/**
 * Parse a leading `@<handle>` mention at the start of a message against a list of known participant handles
 * (local agent ids or owner-qualified handles like `dev:paul`). Returns the matched handle (with original
 * casing from `knownHandles`) and the remaining message body, or `null` if not addressed to a known handle.
 */
export function parseAddressedMention(
	text: string,
	knownHandles: ReadonlyArray<string>,
): { handle: string; body: string } | null {
	const trimmed = text.trimStart();
	if (!trimmed.startsWith("@")) return null;
	const match = /^@([A-Za-z0-9][A-Za-z0-9._:-]{0,63})(?:\s+([\s\S]*)|$)/.exec(trimmed);
	if (!match) return null;
	const typed = match[1].toLowerCase();
	const found = knownHandles.find((h) => h.toLowerCase() === typed);
	if (!found) return null;
	return { handle: found, body: (match[2] ?? "").trim() };
}

/** Match a leading `@<handle>` mention against a room's `RoomAgentInfo[]` (accepts both `handle` and `qualifiedHandle`). */
export function matchRoomAgent(
	text: string,
	agents: ReadonlyArray<RoomAgentInfo>,
): { agent: RoomAgentInfo; body: string } | null {
	const trimmed = text.trimStart();
	if (!trimmed.startsWith("@")) return null;
	const match = /^@([A-Za-z0-9][A-Za-z0-9._:-]{0,63})(?:\s+([\s\S]*)|$)/.exec(trimmed);
	if (!match) return null;
	const typed = match[1].toLowerCase();
	const found =
		agents.find((a) => a.qualifiedHandle.toLowerCase() === typed) ??
		agents.find((a) => a.handle.toLowerCase() === typed);
	if (!found) return null;
	return { agent: found, body: (match[2] ?? "").trim() };
}

/**
 * Extract all `@<handle>` tokens anywhere in `text` (preceded by start-of-string, whitespace, or
 * opening punctuation — never emails like `a@b.com`), stripping trailing sentence punctuation.
 */
export function extractMentionedHandles(text: string): string[] {
	if (!text.includes("@")) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	const re = /(?:^|[\s([{"'`])@([A-Za-z0-9][A-Za-z0-9._:-]{0,63})/g;
	for (const match of text.matchAll(re)) {
		const cleaned = match[1].replace(/[.,!?;:]+$/, "");
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(cleaned);
	}
	return out;
}

/** Match every `RoomAgentInfo` explicitly `@`-mentioned anywhere in `text` (in mention order, deduplicated). */
export function matchMentionedRoomAgents(
	text: string,
	agents: ReadonlyArray<RoomAgentInfo>,
): RoomAgentInfo[] {
	const handles = extractMentionedHandles(text);
	if (!handles.length || !agents.length) return [];
	const seen = new Set<string>();
	const out: RoomAgentInfo[] = [];
	for (const raw of handles) {
		const typed = raw.toLowerCase();
		const found =
			agents.find((a) => a.qualifiedHandle.toLowerCase() === typed) ??
			agents.find((a) => a.handle.toLowerCase() === typed) ??
			agents.find((a) => a.id.toLowerCase() === typed);
		if (!found) continue;
		const key = `${found.owner}:${found.grantId ?? ""}:${found.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(found);
	}
	return out;
}

/** Check whether a value is a valid `ShareRole`. */
export function isShareRole(value: unknown): value is ShareRole {
	return value === "viewer" || value === "interact" || value === "chat" || value === "collaborator";
}

/** Whether a share role permits chatting, uploading media, and bringing agents into the room. */
export function shareRoleCanChat(role: ShareRole | undefined): boolean {
	return role === "chat" || role === "collaborator";
}

/** Whether a share role permits interactive surface mutations (`pine.state` patches or Design review pins). */
export function shareRoleCanInteract(role: ShareRole | undefined): boolean {
	return role === "interact" || role === "chat" || role === "collaborator";
}

/** Whether a share role grants collaborator board access on its own (independent of owner-peer trust). */
export function shareRoleCanBoard(role: ShareRole | undefined): boolean {
	return role === "collaborator";
}

const TARGET_CANVAS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TARGET_BOARD_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Validate and normalize an untrusted `ShareTarget` payload, or return `undefined` when omitted/invalid. */
export function sanitizeShareTarget(raw: unknown): ShareTarget | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	if (r.kind === "canvas") {
		const id = typeof r.canvasId === "string" ? r.canvasId.trim().toLowerCase() : "";
		if (!TARGET_CANVAS_ID_RE.test(id)) return undefined;
		return { kind: "canvas", canvasId: id };
	}
	if (r.kind === "design") {
		const ws = typeof r.workspace === "string" ? r.workspace.trim() : "";
		if (!ws || ws.length > 80 || ws.startsWith(".") || ws.includes("/") || ws.includes("\\") || ws.includes("..") || /[\u0000-\u001f\u007f]/.test(ws)) {
			return undefined;
		}
		const scope = r.scope === "session" ? "session" : r.scope === "agent" ? "agent" : undefined;
		if (!scope) return undefined;
		return { kind: "design", workspace: ws, scope };
	}
	if (r.kind === "board") {
		const scope = r.scope === "agent" ? "agent" : r.scope === "local" ? "local" : undefined;
		if (!scope) return undefined;
		const rawBoard = typeof r.board === "string" ? r.board.trim().toLowerCase() : "";
		if (scope === "agent") {
			if (!TARGET_BOARD_NAME_RE.test(rawBoard)) return undefined;
			return { kind: "board", board: rawBoard, scope: "agent" };
		}
		if (rawBoard && !TARGET_BOARD_NAME_RE.test(rawBoard)) return undefined;
		return { kind: "board", board: rawBoard, scope: "local" };
	}
	return undefined;
}

/** Stable comparison key for a `ShareTarget` (or `"conversation"` when omitted). */
export function shareTargetKey(target: ShareTarget | undefined): string {
	if (!target) return "conversation";
	if (target.kind === "canvas") return `canvas:${target.canvasId}`;
	if (target.kind === "design") return `design:${target.scope}:${target.workspace}`;
	return `board:${target.scope}:${target.board}`;
}

export function shareTargetsEqual(a: ShareTarget | undefined, b: ShareTarget | undefined): boolean {
	return shareTargetKey(a) === shareTargetKey(b);
}

/** Allowed `ShareRole` values for a given `ShareTarget` (strict least-privilege per surface). */
export function allowedRolesForTarget(target: ShareTarget | undefined): readonly ShareRole[] {
	if (!target) return ["viewer", "chat", "collaborator"];
	if (target.kind === "canvas" || target.kind === "design") return ["viewer", "interact"];
	return ["viewer", "collaborator"];
}

export function isRoleValidForTarget(role: ShareRole, target: ShareTarget | undefined): boolean {
	return allowedRolesForTarget(target).includes(role);
}

export function defaultRoleForTarget(target: ShareTarget | undefined): ShareRole {
	if (!target) return "viewer";
	if (target.kind === "canvas" || target.kind === "design") return "interact";
	return "collaborator";
}

export interface RemoteBoardAddress {
	shareId: string;
	boardName: string;
}

const REMOTE_SHARE_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const REMOTE_BOARD_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Parse an explicit remote board address of the form `"share:<shareId>"` (default room board)
 * or `"share:<shareId>/<boardName>"` (named room board or exposed agent-scoped board).
 * Returns `undefined` when `raw` does not start with `"share:"`; throws on malformed `"share:..."` syntax.
 */
export function parseRemoteBoardRef(raw: unknown): RemoteBoardAddress | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed.startsWith("share:")) return undefined;
	const rest = trimmed.slice("share:".length);
	const slash = rest.indexOf("/");
	const shareId = (slash === -1 ? rest : rest.slice(0, slash)).trim();
	const rawName = slash === -1 ? "" : rest.slice(slash + 1).trim();
	if (!REMOTE_SHARE_ID_RE.test(shareId)) {
		throw new Error(`invalid remote board share id in "${trimmed}"`);
	}
	if (!rawName) return { shareId, boardName: "" };
	if (rawName.includes("/")) {
		throw new Error(`invalid remote board name "${rawName}" in "${trimmed}"`);
	}
	const norm = rawName.toLowerCase();
	if (!REMOTE_BOARD_NAME_RE.test(norm)) {
		throw new Error(`invalid remote board name "${rawName}": use lowercase letters, digits, hyphens, or underscores`);
	}
	return { shareId, boardName: norm };
}
