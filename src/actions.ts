// What a tool call is.
//
// One function sorts every tool call into a class, and the gate (src/agents.ts) decides per
// class and mode. What is critical is put to the owner in every conversation; after outside
// content, so is what sends something out. No model judges an action.
import os from "node:os";
import path from "node:path";
import { reaches, verbs } from "./access.ts";
import { isGitRunPath, isInside, ownFileOf, realish, type Roots, tilde } from "./security.ts";

/**
 * look:     only reads. Never asked about.
 * local:    changes something inside the agent's own folders (or the folder opened for the conversation).
 * reach:    acts beyond them: a shell that reaches the account or the network, a file elsewhere, a download.
 * send:     tells somebody or something outside: a message, an event, a server's tool that acts, another agent that can.
 * own:      the agent's memory and instructions, which are read into every later conversation.
 * critical: what makes other programs run or opens the account: shell startup files, keys, hooks; and destroying a lot at once.
 * setup:    changes pine itself. Such a tool asks the owner by its own rules.
 */
export type ActionClass = "look" | "local" | "reach" | "send" | "tell" | "own" | "critical" | "setup";

/** Tools that only look. */
export const LOOK_TOOLS = ["read", "grep", "find", "ls", "state_get", "events", "sources", "read_source", "tool_search", "manual", "schedules", "mcp_servers", "skills", "models", "peers", "stop_program", "question", "todo", "design", "canvas", "open_file", "agents", "settings", "routes", "find_tools", "conversations", "read_conversation", "boards", "board_read", "extensions", "storage", "workspace_files"];
/** The tools that write on a board (src/boards.ts). */
const BOARD_WRITES = ["board_post", "board_claim", "board_progress", "board_done", "board_answer"];
/** Tools that change pine's setup or ask for access. Each asks the owner where it matters, so the gate does not ask again. */
export const SETUP_TOOLS = ["request_access", "add_mcp_server", "remove_mcp_server", "add_source", "remove_source", "add_source_type", "remove_source_type", "add_extension", "update_extension", "remove_extension", "add_skill", "remove_skill", "add_schedule", "remove_schedule", "create_agent", "update_agent", "rename_agent", "remove_agent", "export_agent", "import_agent", "set_setting", "add_route", "remove_route", "add_decision_model", "remove_decision_model", "add_model_server", "remove_model_server", "add_model", "configure_model", "remove_model", "sign_in", "sign_out", "sign_in_mcp_server", "set_conversation", "remove_conversation", "clean_workspace", "cleanup", "set_notifications", "catalog_sync"];

/**
 * Files and folders in the owner's home that make other programs run, or that are the keys to
 * the account. Writing one is never routine, whatever the conversation has read.
 */
const PROTECTED_HOME = [
	".zshrc", ".zshenv", ".zprofile", ".zlogin", ".bashrc", ".bash_profile", ".bash_login", ".profile", ".envrc",
	".config/fish", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".config/gcloud", ".docker/config.json", ".netrc", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc",
	".gitconfig", ".config/git", "Library/LaunchAgents", ".config/systemd", ".config/autostart",
	// Windows: what PowerShell runs at its start, and what Windows starts at sign-in.
	"Documents/PowerShell", "Documents/WindowsPowerShell", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup",
];
/** Parts of a path that mean the same anywhere: a repository's hooks and configuration run programs for whoever uses git there. */
const PROTECTED_ANYWHERE = new RegExp(String.raw`(^|/)\.git/(modules/.+/)?(hooks(/|$)|config$)|(^|/)\.husky(/|$)`, process.platform === "darwin" || process.platform === "win32" ? "i" : "");

/** Whether a file is one of the protected ones. */
export function isProtectedPath(p: string): boolean {
	return protectedAt(p, realish(os.homedir()));
}

function protectedAt(p: string, home: string): boolean {
	return PROTECTED_ANYWHERE.test(p.replace(/\\/g, "/")) || (isInside(home, p) && PROTECTED_HOME.some((rel) => isInside(path.join(home, rel), p)));
}

/** Split one shell pipeline/list segment into unquoted words, or return undefined on tricky quoting. */
function shellWords(part: string): string[] | undefined {
	const words: string[] = [];
	let cur = "";
	let inWord = false;
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < part.length; i++) {
		const ch = part[i];
		if (quote === "'") {
			if (ch === "'") quote = null;
			else cur += ch;
			continue;
		}
		if (quote === '"') {
			if (ch === '"') quote = null;
			else if (ch === "\\" && i + 1 < part.length) {
				const next = part[i + 1];
				if (next === '"' || next === "\\" || next === "$" || next === "`") {
					cur += next;
					i++;
				} else cur += ch;
			} else cur += ch;
			continue;
		}
		if (ch === " " || ch === "\t") {
			if (inWord) {
				words.push(cur);
				cur = "";
				inWord = false;
			}
			continue;
		}
		if (ch === "$" && part[i + 1] === "'") return undefined; // ANSI-C quoting ($'...') can hide arbitrary bytes
		if (ch === "'" || ch === '"') {
			quote = ch;
			inWord = true;
			continue;
		}
		if (ch === "\\") {
			if (i + 1 >= part.length) return undefined;
			cur += part[++i];
			inWord = true;
			continue;
		}
		cur += ch;
		inWord = true;
	}
	if (quote !== null) return undefined;
	if (inWord) words.push(cur);
	return words;
}

/** Split a command on unquoted &&, ||, ;, |. Returns undefined if quotes are unclosed. */
function splitSegments(text: string): string[] | undefined {
	const segs: string[] = [];
	let start = 0;
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote === "'") {
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\" && i + 1 < text.length) i++;
			else if (ch === '"') quote = null;
			continue;
		}
		if (ch === "\\") {
			if (i + 1 >= text.length) return undefined;
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === ";" || ch === "|") {
			const step = ch === "|" && text[i + 1] === "|" ? 2 : 1;
			segs.push(text.slice(start, i));
			i += step - 1;
			start = i + 1;
		} else if (ch === "&" && text[i + 1] === "&") {
			segs.push(text.slice(start, i));
			i += 1;
			start = i + 1;
		}
	}
	if (quote !== null) return undefined;
	segs.push(text.slice(start));
	return segs;
}

/** Commands that only look, as far as their name says. */
const READ_ONLY = new Set(["ls", "cat", "head", "tail", "wc", "pwd", "echo", "printf", "date", "whoami", "id", "uname", "hostname", "which", "type", "file", "stat", "du", "df", "ps", "lsof", "env", "printenv", "grep", "rg", "find", "fd", "tree", "sort", "uniq", "cut", "tr", "diff", "cmp", "basename", "dirname", "realpath", "true", "test", "sleep", "jq", "nproc", "uptime"]);
const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "blame", "ls-files", "rev-parse", "describe", "shortlog", "remote", "branch", "tag", "stash list"]);

/**
 * Whether a command line only looks. Deliberately narrow: anything that could write (a
 * redirect, a substitution, an option that runs or deletes) is not one. Benign /dev/null and
 * fd-duplication redirects (2>/dev/null, 2>&1) are allowed.
 */
export function readOnlyCommand(command: string): boolean {
	// Strip benign /dev/null and fd-to-fd redirections (e.g. 2>/dev/null, 2>&1) before checking for redirects.
	const text = command
		.replace(/(^|\s)(?:[012&]?>>?\s*\/dev\/null|[12]>&[12])(?=\s|$|[;&|])/g, "$1")
		.trim();
	// Reject remaining redirections, substitutions, newlines/CR, and single '&' (background execution, not '&&').
	if (!text || /[<>`\r\n]|\$\(|\$\{/.test(text) || /(^|[^&])&([^&]|$)/.test(text)) return false;
	const parts = splitSegments(text);
	if (!parts) return false;
	for (const part of parts) {
		const words = shellWords(part.trim());
		if (!words || !words.length) return false;
		const name = words[0].split("/").pop() ?? "";
		if (!name) return false;
		const args = words.slice(1);
		if (name === "git") {
			// Reject config/exec/repo-dir overrides (-c, --config-env, --exec-path, --git-dir, --work-tree)
			// that can execute core.fsmonitor/core.pager/diff.external from attacker-controlled config.
			if (
				args.some(
					(w) =>
						w === "-c" ||
						w.startsWith("-c") ||
						w === "--config-env" ||
						w.startsWith("--config-env=") ||
						w === "--exec-path" ||
						w.startsWith("--exec-path=") ||
						w === "--git-dir" ||
						w.startsWith("--git-dir=") ||
						w === "--work-tree" ||
						w.startsWith("--work-tree="),
				)
			) {
				return false;
			}
			let idx = 1;
			while (idx < words.length && words[idx].startsWith("-")) {
				// Global flags that take a separate argument (e.g. -C <dir>).
				if (["-C", "--namespace", "--super-prefix"].includes(words[idx])) idx += 2;
				else idx += 1;
			}
			const sub = words[idx] ?? "";
			const rest = words.slice(idx + 1);
			if (!READ_ONLY_GIT.has(sub)) return false;
			// "git branch -D x", "git remote add", "git tag -d": the same word, another thing.
			if (rest.some((w) => /^-[^-]*[dDmM]/.test(w) || w === "--delete" || w === "--force" || w === "add" || w === "remove" || w === "rm" || w === "set-url" || w === "rename")) return false;
			// Bare positional args on branch/tag create a new branch or tag; -a/-s/-u/-F on tag create tags.
			if (sub === "branch") {
				if (rest.some((w) => /^-[^-]*[cCmMdDf]/.test(w) || /^--(move|copy|delete|force|create-reflog|set-upstream-to|unset-upstream|edit-description|track|no-track)(=|$)/.test(w))) return false;
				const hasList = rest.some((w) => w === "-l" || w === "--list" || w === "--contains" || w === "--no-contains" || w === "--merged" || w === "--no-merged" || w === "--points-at");
				if (!hasList && rest.some((w) => !w.startsWith("-"))) return false;
			}
			if (sub === "tag") {
				if (rest.some((w) => /^-[^-]*[asumFdDf]/.test(w) || /^--(annotate|sign|local-user|message|file|delete|force|cleanup)(=|$)/.test(w))) return false;
				const hasList = rest.some((w) => w === "-l" || w === "--list" || w === "-v" || w === "--verify" || w === "--contains" || w === "--no-contains" || w === "--merged" || w === "--no-merged" || w === "--points-at");
				if (!hasList && rest.some((w) => !w.startsWith("-"))) return false;
			}
			if (sub === "remote") {
				const subArg = rest.find((w) => !w.startsWith("-"));
				if (subArg && subArg !== "show" && subArg !== "get-url") return false;
			}
			// "git diff --output $HOME/.zshrc": the subcommand only looks, the option writes its answer
			// into a file, which the next program to start may read. (git has no short form of it:
			// "git ls-files -o" is --others, and only looks.)
			if (rest.some((w) => w === "--output" || w.startsWith("--output="))) return false;
			continue;
		}
		if (!READ_ONLY.has(name)) return false;
		if (name === "find" && args.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint|fls)/.test(w))) return false;
		if (name === "fd" && args.some((w) => /^-[^-]*[xX]/.test(w) || w === "--exec" || w.startsWith("--exec=") || w === "--exec-batch" || w.startsWith("--exec-batch="))) return false;
		if (name === "rg" && args.some((w) => w === "--pre" || w.startsWith("--pre="))) return false;
		if ((name === "sort" || name === "tree" || name === "uniq") && args.some((w) => /^-[^-]*o/.test(w) || w === "--output" || w.startsWith("--output="))) return false;
		// "uniq input output" writes to its second positional argument.
		if (name === "uniq") {
			let pos = 0;
			for (let i = 0; i < args.length; i++) {
				const w = args[i];
				if (w === "--") {
					pos += args.length - i - 1;
					break;
				}
				if (w.startsWith("-") && w !== "-") {
					if (["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"].includes(w)) i++;
					continue;
				}
				pos++;
			}
			if (pos > 1) return false;
		}
		if (name === "env" && args.length > 0) return false;
	}
	return true;
}

/** Whether a shell command actually modifies a protected host startup/credential file (without false positives on commit messages or search terms). */
function writesProtectedPath(command: string, cwd: string): boolean {
	const home = realish(os.homedir());
	const where = { cwd, shellHome: home, ownerHome: home };
	const hits = reaches(command, where, { relative: true, unlimited: true });
	const protectedHits = hits.filter((r) => protectedAt(realish(r.path), home));
	if (protectedHits.some((r) => r.write)) return true;
	// In-place editors / mutators that don't use ">" or WRITES_ALL (sed -i, perl -i, ssh-keygen -f).
	if (protectedHits.length) {
		const vs = verbs(command, { unlimited: true });
		if (
			(vs.includes("sed") && /(^|\s)-i\b|--in-place\b/.test(command)) ||
			(vs.includes("perl") && /(^|\s)-[a-zA-Z]*i/.test(command)) ||
			vs.includes("ssh-keygen")
		) {
			return true;
		}
	}
	// git config --global / --system writes ~/.gitconfig or system gitconfig directly.
	if (/\bgit\s+config\b[^\n;&|]*\s--(global|system)\b/.test(command) && !/\bgit\s+config\b[^\n;&|]*\s--(list|get|get-all|get-regexp|show-origin)\b/.test(command)) {
		return true;
	}
	return false;
}

/** A shell always runs what is piped into it. The others do so only without a program of their own (-c, -e, -m, a script file): then the download is data. */
const DOWNLOAD_RUN = [
	/\b(curl|wget|fetch)\b[^|;&\n]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/,
	/\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+)?python(\d(\.\d+)?)?\b(?![.\d]|\s+(-[BIOsSuqE]+\s+)*(-[BIOsSuqE]*c|-[BIOsSuqE]*m\s*(?!code\b|asyncio\b)\w|[\w./~-]+\.py\b))/,
	/\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+)?node\b(?!\s+((-pe?|-e|--eval|--print)(?![\w-])|[\w./~-]+\.[cm]?js\b))/,
	/\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+)?perl\b(?!\s+((-[0lnpaw]+\s+)*-[0lnpaw]*[eE]|[\w./~-]+\.pl\b))/,
	/\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+)?ruby\b(?!\s+((-[lnpaw]+\s+)*-[lnpaw]*e|[\w./~-]+\.rb\b))/,
];

function runsDownload(c: string): boolean {
	// A "&" or ";" inside a quoted URL does not end the command. Read both ways, so that `sh -c "curl … | sh"` stays seen.
	const unquoted = c.replace(/"[^"\n]*"|'[^'\n]*'/g, (q) => q.replace(/[|;&]/g, "_"));
	return DOWNLOAD_RUN.some((re) => re.test(c) || re.test(unquoted));
}

/** Why a command line is critical (Hard Red Lines only), or undefined. Patterns are a net, not a wall: what they catch is put to the owner. */
export function criticalCommand(command: string, cwd = process.cwd()): string | undefined {
	return criticalShell(command, cwd, readOnlyCommand(command));
}

function criticalShell(c: string, cwd: string, readOnly: boolean): string | undefined {
	if (runsDownload(c)) return "downloads a program and runs it in one step";
	if (/\brm\s+((-[a-zA-Z]*|--[a-z-]+)\s+)*(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+((-[a-zA-Z]*|--[a-z-]*)\s+)*["']?(\/|~|\$HOME|\$\{HOME\}|\/Users\/[^/\s"']+|\/home\/[^/\s"']+|[A-Za-z]:[\\/]?|[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+|\/[a-z]\/Users\/[^/\s"']+|\/[a-z])[\\/]?(\*)?["']?(\s|$|[;&|)])/i.test(c)) return "deletes a home folder or the whole disk";
	const gitPrefix = String.raw`\bgit(?:\s+(?:-[Cc]\s+\S+|-[cC]\S+|--git-dir(?:=\S+|\s+\S+)|--work-tree(?:=\S+|\s+\S+)|--no-pager|--bare))*`;
	if (new RegExp(`${gitPrefix}\\s+push\\b[^\\n;&|]*(\\s--force\\b(?!-with-lease)|\\s-f\\b|\\s\\+\\S)`).test(c)) return "rewrites what was pushed (force push)";
	if (verbs(c, { unlimited: true, wrappers: true }).some((v) => v.toLowerCase() === "sudo")) return "runs with administrator rights";
	if (!readOnly && writesProtectedPath(c, cwd)) return "touches a file that makes other programs run or holds the keys to the account";
	if (/\b(chmod|chown)\s+-[a-zA-Z]*R[a-zA-Z]*\s+\S+\s+(\/|~|\$HOME|\$\{HOME\})\/?(\*)?(\s|$|[;&|)])/.test(c)) return "changes the permissions of a whole home folder or disk";
	if (/\blaunchctl\s+(load|bootstrap|submit)\b|\bsystemctl\s+(--user\s+)?enable\b|\bcrontab\b(?!\s+-l\b)/.test(c)) return "installs something that keeps running or starts by itself";
	return undefined;
}

/**
 * What a shell without a sandbox ("auto" and "bypass" mode) is refused because it is pine's own:
 * pine's home (configuration, secrets, the other agents' folders), writing pine's program files,
 * the pine program, and pine's control port. In a sandbox the operating system keeps these closed. Here it is this reading
 * of the command line, so it is a net and not a wall: what a script or a variable holds is not
 * seen, and a command that walks a whole folder is not followed into it.
 */
export function pineOwn(command: string, o: { home: string; own?: string[]; ownRead?: string[]; ownWrite?: string[]; code: string; cwd: string; ownerHome: string; port?: number; received?: string[]; acpRead?: string[]; downloads?: string }): string | undefined {
	const where = { cwd: o.cwd, shellHome: o.ownerHome, ownerHome: o.ownerHome };
	const ownWrite = o.ownWrite ?? o.own ?? [];
	const ownRead = o.ownRead ?? o.own ?? [];
	const closedRead = (p: string) => isInside(o.home, p) && !ownRead.some((r) => isInside(r, p)) && !ownWrite.some((r) => isInside(r, p));
	const closedWrite = (p: string) => isInside(o.home, p) && !ownWrite.some((r) => isInside(r, p));
	// What the agent's event sources received lies in pine's home and is read all the same.
	const fromSource = (p: string) => Boolean(o.received?.some((r) => isInside(r, p)));
	// Spilled tool outputs of the conversation's ACP session lie in pine's home and are read-only.
	const fromAcp = (p: string) => Boolean(o.acpRead?.some((r) => isInside(r, p)));
	// Files downloaded by this agent's browser lie in pine's data folder and are read-only.
	const fromDownload = (p: string) => Boolean(o.downloads && isInside(o.downloads, p));
	// A relative path (including "./../../../.env" or ".pine/.env") is read from where the shell starts.
	// After a "cd" that is no longer where the command is, so only what stands up to the first one is read that way.
	const moved = /(^|[;&|(\n])\s*(cd|pushd)\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/.exec(command);
	const start = moved ? command.slice(0, moved.index + moved[0].length) : command;
	const paths = reaches(start, where, { relative: true, unlimited: true });
	if (moved) {
		for (const r of reaches(command, where, { unlimited: true })) {
			if (path.isAbsolute(r.text) || !/(^|\/)\.\.(\/|$)/.test(r.text)) paths.push(r);
		}
	}
	// Resolve each path just once so every check sees the same destination.
	const named = paths.map((r) => ({ ...r, path: realish(r.path) }));
	const changed = named.find((r) => r.write && closedWrite(r.path) && fromSource(r.path));
	if (changed) return `${changed.text} is a file an event source received, which you can read and not change: copy it into your workspace and work on the copy`;
	const changedAcp = named.find((r) => r.write && closedWrite(r.path) && fromAcp(r.path));
	if (changedAcp) return `${changedAcp.text} is an ACP session output folder, which you can read and not change: copy it into your workspace and work on the copy`;
	const changedDownload = named.find((r) => r.write && closedWrite(r.path) && fromDownload(r.path));
	if (changedDownload) return `${changedDownload.text} is a file the browser downloaded, which you can read and not change: copy it into your workspace and work on the copy`;
	const hit = named.find((r) => (r.write ? closedWrite(r.path) : closedRead(r.path)) && !fromSource(r.path) && !fromAcp(r.path) && !fromDownload(r.path));
	if (hit) return `${hit.text} is part of pine itself, which is closed to every agent in every mode`;
	// pine's program files can be read. What a command plainly writes there (a redirect, touch, rm, cp to it) is not run.
	const written = named.find((r) => r.write && isInside(o.code, r.path));
	if (written) return `${written.text} is part of pine's own code, which agents cannot change`;
	if (verbs(command, { unlimited: true }).some((v) => v.toLowerCase() === "pine" || v.toLowerCase() === "pine.js") || /(^|[\s"'/\\])bin[/\\]pine\.js(\s|$)/i.test(command)) return "the pine program is your owner's way to run and change pine, and not for agents";
	if (o.port && new RegExp(`(localhost\\.?|127\\.\\d+(?:\\.\\d+){0,3}|0(?:\\.0\\.0\\.0)?|2130706433|\\[?::\\]?|\\[?(?:0*:)+0*(?:1|ffff:(?:127\\.\\d+\\.\\d+\\.\\d+|7f[0-9a-f]{2}:[0-9a-f]{1,4}))\\]?)(:|\\s+)${o.port}\\b`, "i").test(command)) return `port ${o.port} on this computer is pine's own control port, which is closed to every agent`;
	return undefined;
}

/** What an agent is told when `pineOwn` refuses a command. */
export const pineOwnRefusal = (why: string) => `Not run: ${why}. Do not look for another way. What pine holds for you, your tools tell you (sources, schedules, mcp_servers, skills, manual).`;

export interface ActionContext {
	roots: Roots;
	/** What a relative path is relative to. */
	cwd: string;
	/** Whether this session's shell reaches beyond the agent's own folders: the account, the network, or no sandbox at all. */
	shellReaches: boolean;
	/** Whether this tool is a family router for the current session (src/catalogue.ts). */
	router?: boolean;
	/** For a tool of an MCP server: whether the server says it only reads, and whether its acting tools are to be looked at. */
	mcp?: { readOnly: boolean; watched: boolean };
	/** For a tool of the bundled app control server: whether it only looks at an app. */
	app?: { look: boolean };
	/** Whether the agent's configuration counts this tool as sending something out (`approveWhenTainted`). */
	sends: boolean;
	/** For the send tool: whether the source it names reaches the owner and nobody else (`toOwner` of its type). */
	toOwner?: boolean;
	/** For the delegate tool targeting `<agent>@<peer>`: the peer's configured trust ("owner" or "untrusted"). */
	peerTrust?: "owner" | "untrusted";
	/** Whether this conversation has handled outside content. */
	tainted?: boolean;
	/** Resolved local file paths being uploaded to a web page (browser_file_upload / browser_drop). */
	uploadPaths?: string[];
	/** Whether an address is one the agent can read anyway. */
	reachable(url: unknown): boolean;
	/** For a shell without a sandbox: why a command is critical because of what it names (pine's own program files), or undefined. */
	names?(command: string): string | undefined;
	/** The agent's own memory or instruction file a shell command writes, as far as its words say (`reaches`), or undefined. */
	ownWrites?(command: string): string | undefined;
}

export interface Action {
	cls: ActionClass;
	/** What makes it that class, when that needs saying. */
	note?: string;
}

/** Sort a tool call into its class. The one place that knows. */
export function classify(tool: string, input: any, ctx: ActionContext): Action {
	// A tool that only hands the call on to the tool that is meant: that call is the one that is looked at.
	if (ctx.router) return { cls: "look" };
	// A message to the owner themself is not information leaving: who reads it is who the agent works for,
	// and an answer in their own chat reaches them the same way. So an agent that watches something can
	// tell its owner what it saw without the owner having to be there to allow it.
	if (ctx.sends) return tool === "send" && ctx.toOwner ? { cls: "tell", note: "a message to the owner, through a source that reaches nobody else" } : { cls: "send" };
	if (tool === "add_skill") return { cls: "own", note: "a skill is part of what the agent is told" };
	// Reading one's own cleanup settings only looks; changing them, tidying or removing files is setup.
	if (tool === "cleanup") {
		const mutates =
			input &&
			typeof input === "object" &&
			["conversationDays", "archiveDays", "ephemeralDays", "runDays", "scratchDays", "cacheMb", "idleDays", "trashDays", "receivedDays", "designDays", "tidy", "sweep", "unsweep", "protect", "unprotect", "now", "remove", "review"].some(
				(k) => input[k] !== undefined && input[k] !== "",
			);
		return { cls: mutates ? "setup" : "look" };
	}
	// Reading one's own background notification setting only looks; changing it is setup.
	if (tool === "set_notifications") return { cls: input?.enabled !== undefined ? "setup" : "look" };
	// Inspecting catalog sync status only looks; advancing origin-base or staging an upstream bundle writes.
	if (tool === "catalog_sync") return { cls: input?.op === "advance_base" || input?.op === "stage_upstream" ? "setup" : "look" };
	// Asking another agent and its conversations to classify files starts delegated runs and updates verdicts.
	if (tool === "workspace_files" && input?.ask === true) return { cls: "setup" };
	// Rendering/exporting, moving between scopes, or handing off a design workspace writes files on disk.
	if (tool === "design" && input?.action === "export") return { cls: "local", note: "renders and writes an exported PDF or PNG inside the design workspace" };
	if (tool === "design" && input?.action === "move") return { cls: "local", note: "moves a design workspace between session and agent scope" };
	if (tool === "design" && input?.action === "handoff") return { cls: "local", note: "copies a design workspace to another session or agent" };
	// Canvas run executes JS inside an open frame; delete permanently removes a canvas from the conversation.
	if (tool === "canvas" && input?.action === "run") return { cls: "local", note: "runs a script inside the open Canvas frame" };
	if (tool === "canvas" && input?.action === "delete") return { cls: "local", note: "deletes a Canvas playground from this conversation" };
	// Subscribing changes what wakes the agent. The gate asks about it where the conversation has read outside content.
	if (SETUP_TOOLS.includes(tool) || tool === "subscribe" || tool === "unsubscribe") return { cls: "setup" };
	if (LOOK_TOOLS.includes(tool)) return { cls: "look" };
	// A conversation's own board is its list of work, shared with its sub-agents, like its list of steps:
	// it changes nothing outside pine. A board with a name is read by other conversations and agents.
	if (BOARD_WRITES.includes(tool)) return input?.board ? { cls: "local", note: "a post on a board that other conversations read" } : { cls: "look" };
	// Taking something off a board cannot be undone: it is asked about in manual mode. (A board that others use
	// is put to the owner by the tool itself, in every mode.)
	if (tool === "board_remove") return { cls: "local", note: "removes from a board for good" };
	// App control. Looking at an app only reads. Acting in one is what the owner said yes to, app by
	// app, for the conversation: it is not asked about click by click. An owner who wants each
	// action looked at sets "approve" on the server.
	if (ctx.app) return ctx.app.look ? { cls: "look" } : ctx.mcp?.watched ? { cls: "send", note: "a tool of a server that acts on your behalf" } : { cls: "local", note: "acts in an app the owner allowed for this conversation" };
	if (ctx.uploadPaths?.length) {
		if (ctx.uploadPaths.some((p) => isProtectedPath(p))) return { cls: "critical", note: "uploads a file that holds credentials or makes other programs run" };
		return { cls: "send", note: "uploads local files to a web page" };
	}
	if (ctx.mcp) return ctx.mcp.readOnly ? { cls: "look" } : ctx.mcp.watched ? { cls: "send", note: "a tool of a server that acts on your behalf" } : { cls: "local" };
	if (tool === "bash") {
		const command = String(input?.command ?? "");
		const readOnly = readOnlyCommand(command);
		const critical = criticalShell(command, ctx.cwd, readOnly) ?? (readOnly ? undefined : ctx.names?.(command));
		if (critical) return { cls: "critical", note: critical };
		if (ctx.ownWrites?.(command)) return { cls: "own", note: "the agent's own memory, instructions or skills" };
		if (readOnly) return { cls: "look" };
		return { cls: ctx.shellReaches ? "reach" : "local" };
	}
	if (tool === "write" || tool === "edit" || tool === "download") {
		const given = typeof input?.path === "string" && input.path ? input.path : ".";
		if (tool !== "download" && ownFileOf(ctx.roots, given, ctx.cwd)) return { cls: "own", note: "the agent's own memory, instructions or skills" };
		const target = tilde(given);
		const p = realish(path.isAbsolute(target) ? target : path.join(ctx.cwd, target));
		if (isProtectedPath(p)) return { cls: "critical", note: "a file that makes other programs run or holds the keys to the account" };
		const watched = [ctx.roots.workspace, ...(ctx.roots.folder ? [ctx.roots.folder] : [])];
		if (watched.some((r) => isGitRunPath(r, p))) return { cls: "critical", note: "a repository's hooks or configuration, which make git run programs" };
		if (tool === "download") return { cls: ctx.reachable(input?.url) ? "local" : "reach" };
		const mine = [ctx.roots.workspace, ctx.roots.sandboxHome, ...(ctx.roots.folder ? [ctx.roots.folder] : [])];
		return { cls: mine.some((r) => isInside(r, p)) ? "local" : "reach" };
	}
	// Delegating to a local agent stays inside pine's trust boundary; delegating to a remote peer
	// is classified by that peer's trust ("owner" -> tell, "untrusted" -> send).
	if (tool === "delegate") {
		if (ctx.peerTrust === "untrusted") return { cls: "send", note: "hands a task to an agent on a sandboxed peer" };
		if (ctx.peerTrust === "owner") return { cls: "tell", note: "hands a task to an agent on an owner-trusted peer" };
		return { cls: "local", note: "hands a task to another agent" };
	}
	if (tool === "ask_conversation") return { cls: "local", note: "messages another conversation" };
	if (tool === "start_conversation") return { cls: "local", note: "starts a new conversation and sends it a message" };
	if (tool === "send") return ctx.toOwner ? { cls: "tell", note: "a message to the owner, through a source that reaches nobody else" } : { cls: "send", note: "sends a message through an event source" };
	// Files for the agent whose task this is: copies, made by pine, into that agent's workspace. Nothing leaves pine.
	if (tool === "give_files") return { cls: "local", note: "gives copies of files to the agent that handed this task on" };
	// Listing open sub-task worktrees only reads; removing one deletes that worktree (and its branch unless keepBranch).
	if (tool === "remove_worktree") return typeof input?.name === "string" && input.name.trim() ? { cls: "local", note: "removes a sub-task worktree of this conversation" } : { cls: "look" };
	return { cls: "local" };
}

/** What an agent is told when it tries to act while its owner has it planning. */
export const PLAN_REFUSAL =
	"Not done: you are in plan mode. In plan mode you look, read, search and ask, and nothing is changed, run or sent. Do not try another way to do it. When you have seen enough, answer with your plan: what you would do, in which order, in which files, and what could go wrong. Your owner reads it and switches the mode when it is to be carried out.";
