/** A GitHub table: header and body rows of cell source, and the alignment of each column. */
export interface MdTable {
	rows: string[][];
	align: Array<"left" | "center" | "right" | "none">;
	eol: string;
}

const ALIGN = /^:?-+:?$/;

function cellsOf(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
	const cells: string[] = [];
	let cur = "";
	for (let i = 0; i < s.length; i++) {
		if (s[i] === "\\" && s[i + 1] === "|") {
			cur += "\\|";
			i++;
			continue;
		}
		if (s[i] === "|") {
			cells.push(cur.trim());
			cur = "";
			continue;
		}
		cur += s[i];
	}
	cells.push(cur.trim());
	return cells;
}

function alignOf(cell: string): MdTable["align"][number] {
	const left = cell.startsWith(":");
	const right = cell.endsWith(":");
	if (left && right) return "center";
	if (right) return "right";
	if (left) return "left";
	return "none";
}

function alignCell(align: MdTable["align"][number]): string {
	if (align === "center") return ":---:";
	if (align === "right") return "---:";
	if (align === "left") return ":---";
	return "---";
}

/** Reads a pipe table, or nothing if the text is not one. */
export function parseTable(text: string): MdTable | undefined {
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
	if (lines.length < 2) return;
	const header = cellsOf(lines[0]);
	const delim = cellsOf(lines[1]);
	if (!header.length || delim.length !== header.length || !delim.every((cell) => ALIGN.test(cell))) return;
	const rows = [header, ...lines.slice(2).filter((line) => line.trim()).map(cellsOf)];
	for (const row of rows) while (row.length < header.length) row.push("");
	return { rows: rows.map((row) => row.slice(0, header.length)), align: delim.map(alignOf), eol };
}

/** Writes a table back with leading and trailing pipes, as the live editor draws it. */
export function writeTable(table: MdTable): string {
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	return [line(table.rows[0]), line(table.align.map(alignCell)), ...table.rows.slice(1).map(line)].join(table.eol);
}

function escapeCell(text: string): string {
	return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** The Markdown of one cell, from what is drawn in it. */
export function cellFromDom(node: Node): string {
	if (node.nodeType === Node.TEXT_NODE) return escapeCell(node.textContent ?? "");
	if (!(node instanceof HTMLElement)) return "";
	const inner = [...node.childNodes].map(cellFromDom).join("");
	switch (node.tagName) {
		case "STRONG":
		case "B":
			return inner ? `**${inner}**` : "";
		case "EM":
		case "I":
			return inner ? `*${inner}*` : "";
		case "CODE":
			return `\`${(node.textContent ?? "").replace(/`/g, "")}\``;
		case "A": {
			const href = node.getAttribute("href") ?? node.dataset.address ?? "";
			return href ? `[${inner}](${href})` : inner;
		}
		case "DEL":
		case "S":
			return inner ? `~~${inner}~~` : "";
		case "BR":
			return "<br>";
		default:
			return inner;
	}
}

export function tableCells(table: HTMLTableElement): HTMLTableCellElement[] {
	return [...table.querySelectorAll<HTMLTableCellElement>("th, td")];
}
