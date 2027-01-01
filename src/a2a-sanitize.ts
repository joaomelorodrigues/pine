// Pure security & formatting helpers for rendering untrusted remote A2A v1.0 AgentCards and Artifacts.
// Shared between backend/tests (`src/`) and Desktop/Web UI (`desktop/src/`) with zero imports or Node deps.

/** Pine A2A v1.0 extension URI advertising that an agent explicitly opted in to `a2a.bundle` cloning. */
export const PINE_A2A_EXPORTABLE_EXTENSION_URI = "https://pmndre.dev/pine/a2a/exportable-bundle/v1" as const;

/** Scoped Pine A2A v1.0 artifact URI scheme resolved only over authenticated PeerChannel `a2a.artifact_read`. */
export const PINE_A2A_ARTIFACT_SCHEME = "pine-a2a://artifact/" as const;

const A2A_ARTIFACT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Parse a Pine A2A artifact URI (`pine-a2a://artifact/<id>`).
 * Returns the validated artifact id, or undefined for any other scheme or malformed id.
 */
export function parseA2AArtifactUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed.startsWith(PINE_A2A_ARTIFACT_SCHEME)) return undefined;
	const id = trimmed.slice(PINE_A2A_ARTIFACT_SCHEME.length);
	return A2A_ARTIFACT_ID_RE.test(id) ? id : undefined;
}

/**
 * Validate a URL coming from an untrusted remote A2A Artifact or AgentCard.
 * Returns a normalized URL string ONLY for `https:` or `http:` (never `javascript:`, `data:`, `vbscript:`, `file:`, or protocol-relative `//`).
 */
export function sanitizeA2AExternalHref(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) return undefined;
	// Reject ASCII control characters, whitespace injection, or protocol-relative URLs.
	if (/[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.startsWith("//")) return undefined;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

/**
 * Validate a Pine P2P interface URI (`pine-p2p://<peerId>/<agent>`) for display as inert monospace metadata.
 */
export function sanitizeA2AInterfaceUri(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
	if (/^pine-p2p:\/\/[A-Za-z0-9._~%-]+\/[A-Za-z0-9._~%-]+$/.test(trimmed)) return trimmed;
	return sanitizeA2AExternalHref(trimmed);
}

/** Return true if a remote A2A v1.0 AgentCard advertises opt-in P2P bundle cloning (`a2a.bundle`). */
export function a2aCardIsExportable(card: { capabilities?: { extensions?: Array<{ uri?: string } | null> } }): boolean {
	return Boolean(card.capabilities?.extensions?.some((ext) => ext?.uri === PINE_A2A_EXPORTABLE_EXTENSION_URI));
}

export interface A2AStateDisplay {
	label: string;
	tone: "neutral" | "info" | "good" | "warn" | "bad";
	spinning: boolean;
}

export function formatA2ATaskState(state: string): A2AStateDisplay {
	switch (state) {
		case "TASK_STATE_SUBMITTED":
			return { label: "Submitted", tone: "info", spinning: true };
		case "TASK_STATE_WORKING":
			return { label: "Working", tone: "info", spinning: true };
		case "TASK_STATE_COMPLETED":
			return { label: "Completed", tone: "good", spinning: false };
		case "TASK_STATE_FAILED":
			return { label: "Failed", tone: "bad", spinning: false };
		case "TASK_STATE_CANCELED":
			return { label: "Canceled", tone: "neutral", spinning: false };
		case "TASK_STATE_REJECTED":
			return { label: "Rejected", tone: "bad", spinning: false };
		case "TASK_STATE_INPUT_REQUIRED":
			return { label: "Input required", tone: "warn", spinning: false };
		case "TASK_STATE_AUTH_REQUIRED":
			return { label: "Auth required", tone: "warn", spinning: false };
		default:
			return { label: String(state), tone: "neutral", spinning: false };
	}
}

/** Estimate decoded byte length of a base64 string without allocating the full binary buffer. */
export function estimateBase64Bytes(raw: string): number {
	const clean = raw.replace(/\s+/g, "");
	if (!clean) return 0;
	const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
}

export function formatBytesCompact(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
