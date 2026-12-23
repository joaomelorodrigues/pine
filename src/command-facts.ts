// What a command is shown as when the owner is asked about it: the agent's own sentence, and a few plain words of
// pine's on what it does. They explain and decide nothing: the gate reads the command for itself (`classify` in
// actions.ts). It is a net and not a wall, so nothing found is never said to be harmless: the command stands below.
import { type ApprovalDetails, toolApprovalDetails } from "./security.ts";

/** What the agent is told of the sentence it gives with a command. The first one is all that a short declaration keeps. */
export const ABOUT_PARAM = "What the command does and why, in one short plain sentence, in your owner's language. They read it when they are asked to allow it.";

/** Where a program's name stands: at the start, after another command, inside quotes or `$(`, or behind a word that runs it. */
const AT = String.raw`(?:^|[;&|({\x60'"\n]|\b(?:sudo|xargs|do|then|else|env|nohup|time|exec|command)\s(?:-\S+\s+|\w+=\S*\s+)*)\s*(?:\S*\/)?`;
const runs = (what: string) => new RegExp(AT + `(?:${what})(?=[\\s;&|)'"\\x60]|$)`);

const DOES: Array<[string, RegExp]> = [
	["runs as administrator", runs("sudo|doas")],
	["deletes files", new RegExp(`${runs("rm|rmdir|unlink|shred|trash|git\\s+clean").source}|\\bfind\\b[^;|&\\n]*\\s-delete\\b|\\brsync\\b[^;|&\\n]*\\s--delete`)],
	["throws away changes that are not committed", /\bgit\b[^;|&\n]*\sreset\b[^;|&\n]*--hard\b/],
	["publishes to Git", /\bgit\b[^;|&\n]*\spush\b/],
	["overwrites what was published", /\bgit\b[^;|&\n]*\spush\b[^;|&\n]*\s(-f\b|--force|\+\S)/],
	["publishes a package", /\b(npm|pnpm|yarn|bun|cargo)\s+publish\b/],
	["changes things on GitHub", /\bgh\s+\w+\s+(create|merge|close|edit|delete|comment|review|reopen)\b/],
	["installs software", /\b(npm|pnpm|yarn|bun|brew|pip3?|gem|cargo|go|apt|apt-get|dnf|uv)\s+(i|install|ci|add|get|upgrade|update)\b/],
	["uses the internet", new RegExp(`${runs("curl|wget|ssh|scp|sftp").source}|\\bgit\\b[^;|&\\n]*\\s(clone|fetch|pull)\\b`)],
	["runs what it downloads", /\b(curl|wget)\b[^;&\n]*\|\s*(sudo\s+)?\S*(sh|python\d?|node|perl|ruby)\b/],
	["stops programs", runs("kill|pkill|killall")],
	["sets something to start by itself", runs("launchctl|crontab|systemctl")],
];

/** What pine sees in a command, in a few plain words. Empty when it sees nothing that it has a word for. */
export const commandDoes = (command: string): string[] => DOES.filter(([, found]) => found.test(command)).map(([says]) => says);

/** A command as the owner is asked about it. */
export function commandDetails(input: any): ApprovalDetails {
	const { headline, code } = toolApprovalDetails("bash", input);
	const said = typeof input?.description === "string" ? input.description.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim() : "";
	const does = commandDoes(String(input?.command ?? "")).join(", ");
	return { headline, ...(said ? { said } : {}), ...(does ? { does } : {}), ...(code ? { code } : {}) };
}
