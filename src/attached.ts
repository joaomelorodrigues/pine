// The files an owner sent with a message, read back from the note that pine puts under it (submit() in agents.ts).
// Pure, with no Node imports: the daemon and the app's page share it.

/** A file's own name: without its folder, and without the mark that keeps names in inbox/ apart. */
export function attachmentName(rawPath: string): string {
	const trimmed = rawPath.trim();
	const base = trimmed.split(/[\\/]/).pop() ?? "";
	return /(?:^|[\\/])inbox[\\/]/.test(trimmed) ? base.replace(/^[0-9a-z]{7,}-/, "") : base;
}

/** A path written into a message by the app, `@"/Users/me/My files/"`; a folder's ends in a separator. */
export const PATH_MENTION = /(?<=^|[\s([{])@"((?:\/|[A-Za-z]:[\\/]|\\\\)[^"\n]*)"/g;

/** A message in one line of a list or a heading: its paths by their names alone. */
export const pathNames = (text: string): string => text.replace(PATH_MENTION, (_, p: string) => p.split(p.startsWith("/") ? "/" : /[\\/]/).filter(Boolean).pop() ?? p);

/** The names of the files that came with a message. */
export function attachedFiles(prompt: string): string[] {
	const m = prompt.match(/\[files attached by your owner, saved in your workspace: ([^\]]+)\]\s*$/);
	return m ? (m[1].split(";")[0] ?? "").split(",").map(attachmentName).filter(Boolean) : [];
}
