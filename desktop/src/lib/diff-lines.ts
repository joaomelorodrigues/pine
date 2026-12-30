export type DiffLineKind = "file" | "meta" | "hunk" | "added" | "removed" | "context";

export interface DiffLine {
	kind: DiffLineKind;
	text: string;
}

// Unified diff headers carry a trailing space (`--- a/...`, `+++ b/...`), so code lines that
// happen to add `++x` or remove `--x` (`+++x` / `---x`) still classify as added/removed lines.
const FILE_PREFIXES = ["diff ", "--- ", "+++ "];
const META_PREFIXES = [
	"index ",
	"new file mode",
	"deleted file mode",
	"old mode",
	"new mode",
	"similarity index",
	"dissimilarity index",
	"rename from ",
	"rename to ",
	"copy from ",
	"copy to ",
	"Binary files ",
	"\\ ",
];

/** Splits a unified diff into classified lines with leading diff markers stripped on changes/context. */
export function parseDiffLines(text: string): DiffLine[] {
	return text
		.replace(/\r?\n$/, "")
		.split(/\r?\n/)
		.map((line): DiffLine => {
			if (line.startsWith("@@")) return { kind: "hunk", text: line };
			if (FILE_PREFIXES.some((p) => line.startsWith(p))) return { kind: "file", text: line };
			if (META_PREFIXES.some((p) => line.startsWith(p))) return { kind: "meta", text: line };
			if (line.startsWith("+")) return { kind: "added", text: line.slice(1) };
			if (line.startsWith("-")) return { kind: "removed", text: line.slice(1) };
			return { kind: "context", text: line.startsWith(" ") ? line.slice(1) : line };
		});
}

/**
 * Strips shared leading indentation within each hunk (expanding tabs to 2 spaces) so compact
 * inline diff previews show the actual code instead of blank leading columns.
 */
export function dedentDiffHunks(text: string): string {
	const rawLines = text.replace(/\r?\n$/, "").split(/\r?\n/);
	const out: string[] = [];
	let hunk: string[] = [];

	const flush = () => {
		if (!hunk.length) return;
		const expanded = hunk.map((line) => {
			const prefix = line[0];
			if (prefix === "+" || prefix === "-" || prefix === " ") {
				return { prefix, body: line.slice(1).replace(/\t/g, "  ") };
			}
			return { prefix: "", body: line };
		});
		let minIndent = Number.POSITIVE_INFINITY;
		for (const item of expanded) {
			if (!item.prefix || !item.body.trim()) continue;
			const m = item.body.match(/^ +/);
			const indent = m ? m[0].length : 0;
			if (indent < minIndent) minIndent = indent;
		}
		const trim = Number.isFinite(minIndent) ? minIndent : 0;
		for (const item of expanded) {
			if (!item.prefix) out.push(item.body);
			else out.push(`${item.prefix}${item.body.slice(Math.min(trim, item.body.length))}`);
		}
		hunk = [];
	};

	for (const line of rawLines) {
		if (line.startsWith("@@")) {
			flush();
			out.push(line);
		} else {
			hunk.push(line);
		}
	}
	flush();
	return out.join("\n");
}
