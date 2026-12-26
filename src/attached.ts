// The files an owner sent with a message, read back from the note that pine puts under it (submit() in agents.ts).
// Pure, with no Node imports: the daemon and the app's page share it.

/** A file's own name: without its folder, and without the mark that keeps names in inbox/ apart. */
export function attachmentName(rawPath: string): string {
	const trimmed = rawPath.trim();
	const base = trimmed.split(/[\\/]/).pop() ?? "";
	return /(?:^|[\\/])inbox[\\/]/.test(trimmed) ? base.replace(/^[0-9a-z]{7,}-/, "") : base;
}

/** The names of the files that came with a message. */
export function attachedFiles(prompt: string): string[] {
	const m = prompt.match(/\[files attached by your owner, saved in your workspace: ([^\]]+)\]\s*$/);
	return m ? (m[1].split(";")[0] ?? "").split(",").map(attachmentName).filter(Boolean) : [];
}
