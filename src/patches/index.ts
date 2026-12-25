// Internal pi patch extensions shipped with pine.
//
// Each file in this folder bridges a specific upstream pi limitation (documented with its tracking
// issue) until pi implements it natively. Patches are registered as internal `extensionFactories`
// inside `src/agents.ts` — they never appear in Settings > Extensions, require no user setup, and
// auto-no-op once upstream pi supports the capability natively so removing one is a one-file delete.

import type { Trust } from "../types.ts";
import { nativeVideoPatch } from "./native-video.ts";

export interface PatchContext {
	/** Working directory of the session (agent workspace or opened folder). */
	cwd: string;
	/** Agent workspace root (where `inbox/` owner attachments live). */
	workspace: string;
	/** Session trust level (`"owner"` or `"untrusted"`). */
	trust: Trust;
	/**
	 * Read up to `maxBytes` from a file using the session's own sandbox/access policy.
	 * Returns `undefined` if the file cannot be read.
	 */
	readFile: (filePath: string, maxBytes: number) => Promise<{ bytes: Buffer; truncated: boolean } | undefined>;
}

/** All built-in internal pi patch extension factories for a pi-backed session. */
export function createPatchExtensions(ctx: PatchContext): Array<(pi: any) => void> {
	return [nativeVideoPatch(ctx)];
}
