/** Strip terminal commands but keep tabs and newlines. An unfinished command must not hide the rest of the text. */
const CONTROLS = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_X][^\x1b]*\x1b\\|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const COLOR = /^\x1b\[[0-9;]*m$/;

export const plainText = (text: string): string => text.replace(CONTROLS, "");

/** Only the UI's own styled lines keep their colors. Tabs take two columns in the TUI. */
export function asText(text: unknown, styled = false): string {
	const s = String(text ?? "");
	return (styled ? s.replace(CONTROLS, (seq) => COLOR.test(seq) ? seq : "") : plainText(s)).replaceAll("\t", "  ");
}

/** A pipe gets the original answer. On a terminal, an answer must not issue commands. */
export function cliOutput(value: unknown, tty: boolean): string {
	const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
	return tty ? plainText(text) : text;
}
