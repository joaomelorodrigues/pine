#!/usr/bin/env node
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError, defaultHome, delegatesText, effectiveMcp, loadConfig, mainAgentId, PINE_ROOT, type PineConfig, purposeOf, unsandboxed } from "./config.ts";
import { audit, levelOf } from "./security.ts";
import { pineManual, showRead, showSearch } from "./manual.ts";
import { modelKeys } from "./models.ts";
import { controlBase, ensureDaemon, reachable } from "./service.ts";
import { allSkillsWithExtensions, allUnreadSkills, listAllSkills } from "./skills.ts";
import { readEvents } from "./tui/client.ts";
import { cliOutput } from "./tui/text.ts";
import { whenText } from "./timers.ts";
import { restoreReminders } from "./reminders.ts";
import { expandHome, since } from "./util.ts";

const HELP = `pine - PI neural engine

Start here
  pine                            open the terminal UI (same as "pine tui")
  pine . | pine <folder>          the same, with a tab on that folder: a conversation of the main agent that
                                  works there (the one from last time, if there is one)
  pine <folder> --worktree [name] a new conversation in a worktree of that folder's git repository: a
                                  separate checkout on a branch pine/<name>, apart from other conversations
  pine tui                        chat with your agents; starts a daemon inside if none is running
  pine --ssh <host> [folder]      the same on the pine of another machine, over SSH: <host> as you would write
                                  it after ssh, signing in with a key. A folder is one on that machine
  pine login <provider>           sign in to a model provider (OpenCode, Claude, ChatGPT, ...);
                                  brave or keenable: a key for the agents' web search
  pine logout <provider>
  pine model add <name> <address> [--context tokens] [--images | --no-images] [--reasoning | --no-reasoning]
                                  add a model server of your own (llama.cpp, vLLM, LM Studio, ...): pine asks
                                  the server which models it has, and for a key if it wants one
  pine model list [--all] | pine model remove <name>

Daemon
  pine init [dir] [--yes]         set pine up: a home directory (default ~/.pine) from the example, the browser
                                  the web tools use, and on Linux the sandbox (asks before it runs anything
                                  as administrator; --yes skips the question). Safe to run again
  pine check                      validate the configuration and list what it sets up
  pine list [--json]              the pine daemons running on this computer: pine start, pine service (the
                                  Pine app's), and the terminal UI with a daemon inside. --home: that home's only
  pine killall                    stop all of them (one still there after 12 seconds is killed). --home: that home's only
  pine kill <pid>                 stop one of them, by the number pine list shows
  pine start                      run the daemon in the foreground
  pine run [task...] [--task-file <file>] [--agent id] [--session key] [--cwd dir]
       [--model provider/model] [--thinking level] [--mode auto|safe|bypass|manual|plan]
       [--trajectory <file>] [--json]
                                  run one task headlessly in-process (no daemon) and optionally
                                  export an ATIF-v1.6 trajectory JSON file
  pine service [--keep]           for a UI that is a separate program: find the running daemon or start one,
                                  and say on one line of JSON where it answers and with which token. A daemon
                                  it started runs until this command is ended or the command's input closes (--keep:
                                  only until it is ended)
  pine dev-model [--port 7125] [--model haiku]
                                  OpenAI-compatible model server backed by "claude -p" (development only)
  pine update [--check]           bring pine up to date (npm for an install, git for a checkout) with what the
                                  new version needs; --check only says whether there is something newer
  pine update --next | --release  follow previews of the next release, or releases only; the choice is kept
  pine version                    which version this is and how it is installed
  pine browser-install            fetch the browser again (pine init and pine update do this)
  pine chrome [install | remove]  your own browser (Chrome, Brave, Edge) as the agents' browser: whether pine's
                                  extension is connected; install connects pine to the browsers here, remove takes it back

Talking to a running daemon
  pine status                     running tasks, live sessions, queue
  pine agents                     configured agents, as the daemon has them (JSON)
  pine send <agent> <text...>     give an agent a task and print the answer
       [--session <key>] [--no-wait]
  pine emit <topic> [json]        publish an event
  pine events [--topic <pattern>] [--limit n] [-f]
                                  show the event log; -f follows live
  pine tasks [--agent id] [--status s]    recent tasks
  pine task <id>                  one task in full
  pine cancel <id>                stop a task

Peers
  pine peer [list | status]       paired Pine instances, online status, and remote agents
  pine peer add <name> --ssh <host> [--trust owner|untrusted] [--agents a,b]
                                  pair a Pine over SSH (runs "pine peer stdio" on the remote host)
  pine peer invite <name> [--trust untrusted|owner] [--agents a,b] [--auto|--ask] [--rate N] [--files]
                                  create a single-use P2P invite link (pine://peer#..., 10 min TTL)
  pine peer join <link> [--name <alias>] [--trust untrusted|owner] [--agents a,b]
                                  accept a peer invite link (exposes no local agents by default)
  pine peer update <name> [--rename <new>] [--ssh <host>] [--trust ...] [--agents ...] [--auto|--ask] [--rate N] [--files|--no-files]
  pine peer remove <name>         revoke a peer immediately
  pine peer stdio                 bridge stdin/stdout to the local daemon peer channel (used over SSH)
  pine share a2a card <share-id> [--agent <id>] [--json]
                                  fetch A2A v1.0 AgentCard(s) over a remote share's WebRTC PeerChannel
  pine share a2a send <share-id> <prompt...> [--agent <id>] [--async] [--json]
                                  send an A2A v1.0 task over a remote share's WebRTC PeerChannel
  pine share a2a get <share-id> <task-id> [--json]
                                  fetch an A2A v1.0 task over WebRTC PeerChannel
  pine share a2a cancel <share-id> <task-id> [--json]
                                  cancel an A2A v1.0 task over WebRTC PeerChannel
  pine state [key-pattern]        shared state
  pine approvals                  open approval requests
  pine approve <id> [--always] [--persist] | pine deny <id>
                                  --always: for that conversation; --persist: save as a rule
  pine permissions [allow|ask|deny <action> <target> | remove <index>] [--agent <id>]
  pine reset <agent> [session]    forget a conversation (also clears the taint)
  pine storage                    how much pine's home holds and where, with what pine removes by itself
  pine storage tidy               remove now what the cleanup settings say goes
  pine storage review             have the main agent go through the agents' workspaces with them now
  pine storage clear <agent> caches|temp|trash|designs
  pine storage fold <folder> | pine storage discard <folder>
                                  a worktree no conversation works in: keep its work on its branch, or drop it
  pine mode <agent> [auto|safe|manual|bypass|plan]
                                  show or change how much an agent may do without asking

Event sources
  pine sources                    configured sources, whether they run, who is subscribed, last event
  pine source trust <name> <owner|untrusted> [--agent id]
                                  change whether a source's events are trusted as yours or untrusted outside content
  pine subscribe <agent> <source> [--session name | --fresh] [--note text] [--throttle 5m | --debounce 5s] [--when json] [--separate]
                                  wake that agent whenever the source reports something: in the agent's main
                                  conversation, only the conversation named with --session, or with
                                  --fresh in a new conversation for every event
  pine subscribe --global <source> [--note text] ...
                                  wake every agent that can use the source
  pine unsubscribe <agent> <source> [--session name]   |   pine unsubscribe --global <source>

Schedules, skills, the manual
  pine schedules                  what is scheduled: for whom, when, and the task
  pine skills                     every skill: whom it is for and where it lies
  pine extensions                 every installed extension: whom it is for and where it came from
  pine manual <words>             search pine's manual, as the agents do; --read <id> shows a part in full

Agents (the main agent does the same when you ask it: create_agent, update_agent, rename_agent, remove_agent)
  pine agent list                 the agents: what each is for, the model, the reach, what it has
  pine agent add <id> [--description "what it is for"] [--instructions "who it is and how it works"]
       [--instructions-file <file>] [--model provider/model] [--tools read,bash,...] [--notify | --no-notify]
  pine agent update <id> [--name "Pine Bot"|none] [--instructions ... | --instructions-file <file>] [--color #rrggbb|none] [--initials AB|none] [--shape pine|cloud|...|none] [--material flat|plush|sticker|matrix|none] [--expression natural|smile|...|none] [--scroll top|follow] [--notify | --no-notify]
       [--soul ... | --soul-file <file>] [--tooling ... | --tooling-file <file>]
       [--model provider/model|default] [--thinking off|low|...|max]
       [--mode auto|safe|manual|bypass|plan|default] [--tools read,bash,...] [--delegates id,id|*]
       [--network | --no-network] [--read /path,/path] [--write /path] [--forget /path] [--listen topic,topic|none]
       [--allow-when-tainted pat,pat|none] [--unattended-approval deny|ask|default]
       [--standard-skills on|off|default] [--cleanup '{"conversationDays": 3, "folders": {"audio": 2}}']
                                  change an agent's settings; give only what changes, the rest stays
  pine agent rename <id> <new-id>  give an agent another id; everything that names it follows:
                                  the agent's folder, conversations, routes, secrets, the others' lists
  pine agent remove <id> [--keep-files] [--yes]
                                  remove an agent with everything it has: conversations, sources,
                                  schedules, servers, skills, routes that wake it, the agent's folder and
                                  private home. --keep-files moves the folder to removed/ instead
  pine agent export <id> <out-dir> [--include <path...>] [--include-memory] [--json]
                                  export an agent as a portable, secret-free Agent Plugins 1.1.0 bundle
  pine agent import <dir-or-git> [--id <id>] [--dry-run] [--json]
                                  import an Agent Plugins 1.1.0 bundle from a folder or git repository

Catalogs
  pine catalog list [--json]      configured agent/plugin catalogs and cached entries
  pine catalog add <source> [--id <id>] [--name <name>] [--refresh] [--json]
                                  add a Git or local directory catalog source
  pine catalog remove <id> [--json]
                                  remove a catalog (persists removal for built-in catalogs too)
  pine catalog enable|disable <id> [--json]
                                  enable or disable a configured catalog
  pine catalog refresh [id] [--json]
                                  fetch and inspect marketplace.json entries (one catalog or all enabled)
  pine catalog install <catalog> <plugin> [--mode agent|attach] [--id <id>] [--agent <id>] [--dry-run] [--json]
                                  install a catalog entry as a new agent or attach a plugin to an agent
  pine catalog validate [dir] [--json]
                                  validate a local catalog repository (marketplace, bundles, skills-lock, secrets; no pine home needed)

Agent Client Protocol (another vendor's agent program as the model, signed in with your plan)
  pine acp available [--any]      what the ACP Registry offers that pine runs (--any: every program it lists)
  pine acp add <id> [--any] [--scripts] [--local <path> [-- args...]]
                                  install from the registry (checked by checksum) or copy a local binary
  pine acp login <id> [--method m]   sign in, the program's own way; the sign-in stays in its home
  pine acp list                   what is installed, with its models (acp-<id>/<model>)
  pine acp models <id>            ask it again which models it has
  pine acp remove <id>            remove it with its sign-in

MCP servers
  pine mcp list                   configured servers, who gets them, and whether they connect
  pine mcp add <name> <https-url> [--agent id] [--description text] [--taints] [--approve always|tainted]
       [--exposure direct|codemode|deferred|hidden] [--timeout seconds]
  pine mcp add <name> [--agent id] -- <command> [args...]
  pine mcp approve <name> <never|tainted|always> [--allow-tools t1,t2|none] [--agent id]
  pine mcp remove <name> [--agent id]
  pine mcp login <name>           sign in to a remote server through the browser (OAuth)
  pine mcp logout <name>

Options
  --home <dir>                    home directory (default $PINE_HOME or ~/.pine)
`;

function parseArgs(argv: string[]) {
	const flags: Record<string, string | boolean> = {};
	const multi: Record<string, string[]> = {};
	const rest: string[] = [];
	const boolFlags = ["follow", "json", "api-key", "oauth", "taints", "offline", "always", "separate", "fresh", "global", "yes", "keep-files", "network", "keep", "detach-stdin", "next", "release", "check", "images", "reasoning", "any", "scripts", "include-memory", "dry-run"];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--") {
			rest.push(...argv.slice(i));
			break;
		}
		if (a === "-f") flags.follow = true;
		else if (a.startsWith("--no-")) flags[a.slice(5)] = false;
		else if (a.startsWith("--")) {
			const name = a.slice(2);
			if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") && !boolFlags.includes(name)) {
				const val = argv[++i];
				flags[name] = val;
				(multi[name] ??= []).push(val);
			} else {
				flags[name] = true;
			}
		} else rest.push(a);
	}
	return { flags, rest, multi };
}

function copyDir(from: string, to: string, skip: (dst: string) => boolean = () => false): string[] {
	const created: string[] = [];
	for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
		const src = path.join(from, entry.name);
		const dst = path.join(to, entry.name === ".env.example" ? ".env" : entry.name);
		if (entry.isDirectory()) {
			fs.mkdirSync(dst, { recursive: true });
			created.push(...copyDir(src, dst, skip));
		} else if (!fs.existsSync(dst) && !skip(dst)) {
			fs.copyFileSync(src, dst);
			fs.chmodSync(dst, 0o600);
			created.push(dst);
		}
	}
	return created;
}

function client(cfg: PineConfig) {
	if (!cfg.http) throw new Error("http is disabled in pine.json, so there is no control API to talk to");
	const tokenFile = path.join(cfg.dataDir, "http-token");
	const token = cfg.http.token ?? (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : "");
	const base = controlBase(cfg);
	const call = async (method: string, url: string, body?: unknown, signal?: AbortSignal) => {
		let res: Response;
		try {
			res = await fetch(base + url, { method, signal, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
		} catch {
			throw new Error(`no daemon answers on ${base}. Start it with "pine start".`);
		}
		const json: any = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
		return json;
	};
	return {
		base,
		token,
		get: (u: string, signal?: AbortSignal) => call("GET", u, undefined, signal),
		post: (u: string, b: unknown = {}) => call("POST", u, b),
		patch: (u: string, b: unknown = {}) => call("PATCH", u, b),
		del: (u: string) => call("DELETE", u),
	};
}

/** Standalone catalog validator (`pine catalog validate [dir] [--json]`) — works without a pine home (CI-friendly). */
async function catalogValidateCommand(dirArg: string | undefined, json: boolean, out: (v: unknown) => void): Promise<void> {
	const { validateCatalogDir } = await import("./agent-catalog.ts");
	const result = validateCatalogDir(dirArg ?? ".");
	if (json) {
		out(result);
		if (!result.ok) process.exitCode = 1;
		return;
	}
	if (!result.ok) {
		const lines = [`Validation failed with ${result.errors.length} error(s):`, ...result.errors.map((e) => `  - ${e}`)];
		out(lines.join("\n"));
		process.exitCode = 1;
		return;
	}
	const title = [result.catalogName ? `"${result.catalogName}"` : path.basename(result.root), result.version ? `v${result.version}` : ""].filter(Boolean).join(" ");
	const lines = [`OK: catalog ${title} (${result.plugins.length} plugin(s), ${result.filesScanned} files scanned, 0 errors)`];
	for (const p of result.plugins) {
		const skills = p.skills.length ? p.skills.join(", ") : "none";
		const locked = p.lockedSkills.length ? ` [lockedSkills: ${p.lockedSkills.join(", ")}]` : "";
		const env = p.requiredEnv.length ? p.requiredEnv.join(", ") : "none";
		lines.push(`  - ${p.name}${p.version ? `@${p.version}` : ""} (${p.kind}) [skills: ${skills}]${locked} [requiredEnv: ${env}]`);
	}
	out(lines.join("\n"));
}

/** pine catalog list | add | remove | enable | disable | refresh | install | validate */
async function catalogCommand(cfg: PineConfig, argv: string[], out: (v: unknown) => void): Promise<void> {
	const { addCatalog, installFromCatalog, listCatalogs, refreshCatalog, removeCatalog, setCatalogEnabled } = await import("./agent-catalog.ts");
	const { flags, rest } = parseArgs(argv.filter((a, i, all) => !(a === "--home" || all[i - 1] === "--home")));
	const sub = rest.shift() ?? "list";
	const some = (list: string[]) => list.join(", ") || "none";
	const daemon = async () => {
		try {
			const api = client(cfg);
			if (!(await reachable(`${api.base}/health`, 5000))) return undefined;
			await api.get("/status");
			return api;
		} catch {
			return undefined;
		}
	};
	switch (sub) {
		case "list": {
			const api = await daemon();
			const catalogs = api ? ((await api.get("/catalogs")) as { catalogs: any[] }).catalogs : listCatalogs(cfg);
			if (flags.json === true) return out({ catalogs });
			if (!catalogs.length) return out("no catalogs configured. Add one with: pine catalog add <dir-or-git>");
			for (const c of catalogs) {
				const badges = [c.builtin ? "builtin" : undefined, c.enabled ? undefined : "disabled", c.commit ? c.commit.slice(0, 7) : undefined].filter(Boolean);
				out(`${c.id}  ${c.name}${badges.length ? `  [${badges.join(", ")}]` : ""}`);
				out(`    source: ${c.source}${c.refreshedAt ? ` · refreshed ${c.refreshedAt}` : " · not refreshed yet"}`);
				if (c.error) out(`    error: ${c.error}`);
				if (c.entries?.length) {
					for (const e of c.entries) {
						out(`    - ${e.name}${e.version ? `@${e.version}` : ""} (${e.kind})${e.description ? ` — ${e.description}` : ""}${e.error ? ` [invalid: ${e.error}]` : ""}`);
					}
				}
			}
			return;
		}
		case "add": {
			const source = rest[0];
			if (!source) throw new Error("usage: pine catalog add <dir-or-git-or-ard> [--id <id>] [--name <name>] [--ard] [--refresh] [--json]");
			if (flags.id === true) throw new Error("--id takes a catalog id");
			if (flags.name === true) throw new Error("--name takes a display name");
			const payload = {
				source,
				...(typeof flags.id === "string" ? { id: flags.id } : {}),
				...(typeof flags.name === "string" ? { name: flags.name } : {}),
				...(flags.ard === true ? { format: "ard" as const } : {}),
				refresh: flags.refresh === true,
			};
			const api = await daemon();
			const catalog = api ? ((await api.post("/catalogs", payload)) as { catalog: any }).catalog : await addCatalog(cfg, payload);
			if (flags.json === true) return out({ catalog });
			return out(
				`Added catalog "${catalog.id}" (${catalog.source})${catalog.refreshedAt ? ` — ${catalog.entries?.length ?? 0} entries` : ""}.${catalog.error ? ` Refresh error: ${catalog.error}` : ""}`,
			);
		}
		case "remove": {
			const id = rest[0];
			if (!id) throw new Error("usage: pine catalog remove <id> [--json]");
			const api = await daemon();
			const res = api ? await api.del(`/catalogs/${encodeURIComponent(id)}`) : removeCatalog(cfg, id);
			if (flags.json === true) return out(res);
			return out(`Removed catalog "${id}".`);
		}
		case "enable":
		case "disable": {
			const id = rest[0];
			if (!id) throw new Error(`usage: pine catalog ${sub} <id> [--json]`);
			const enabled = sub === "enable";
			const api = await daemon();
			const catalog = api ? ((await api.patch(`/catalogs/${encodeURIComponent(id)}`, { enabled })) as { catalog: any }).catalog : setCatalogEnabled(cfg, id, enabled);
			if (flags.json === true) return out({ catalog });
			return out(`${enabled ? "Enabled" : "Disabled"} catalog "${catalog.id}".`);
		}
		case "refresh": {
			const id = rest[0];
			const api = await daemon();
			if (id) {
				const catalog = api ? ((await api.post(`/catalogs/${encodeURIComponent(id)}/refresh`, {})) as { catalog: any }).catalog : await refreshCatalog(cfg, id);
				if (flags.json === true) return out({ catalog });
				return out(`Refreshed catalog "${catalog.id}" (${catalog.entries?.length ?? 0} entries${catalog.commit ? `, commit ${catalog.commit.slice(0, 7)}` : ""}).`);
			}
			const all = api ? ((await api.get("/catalogs")) as { catalogs: any[] }).catalogs : listCatalogs(cfg);
			const targets = all.filter((c) => c.enabled);
			const refreshed: any[] = [];
			for (const c of targets) {
				const res = api ? ((await api.post(`/catalogs/${encodeURIComponent(c.id)}/refresh`, {})) as { catalog: any }).catalog : await refreshCatalog(cfg, c.id);
				refreshed.push(res);
			}
			if (flags.json === true) return out({ catalogs: refreshed });
			if (!refreshed.length) return out("no enabled catalogs to refresh");
			for (const c of refreshed) {
				out(`Refreshed catalog "${c.id}" (${c.entries?.length ?? 0} entries${c.commit ? `, commit ${c.commit.slice(0, 7)}` : ""}).`);
			}
			return;
		}
		case "install": {
			let catalogId = rest[0];
			let pluginName = rest[1];
			if (catalogId && !pluginName && catalogId.includes("/")) {
				const idx = catalogId.indexOf("/");
				pluginName = catalogId.slice(idx + 1);
				catalogId = catalogId.slice(0, idx);
			}
			const usage = "usage: pine catalog install <catalog> <plugin> [--mode agent|attach] [--id <id>] [--agent <id>] [--dry-run] [--json]";
			if (!catalogId || !pluginName) throw new Error(usage);
			if (flags.mode !== undefined && flags.mode !== "agent" && flags.mode !== "attach") {
				throw new Error('--mode must be "agent" or "attach"');
			}
			if (flags.id === true) throw new Error("--id takes an agent id");
			if (flags.agent === true) throw new Error("--agent takes an existing agent id");
			const payload = {
				plugin: pluginName,
				...(typeof flags.mode === "string" ? { mode: flags.mode as "agent" | "attach" } : {}),
				...(typeof flags.id === "string" ? { id: flags.id } : {}),
				...(typeof flags.agent === "string" ? { agentId: flags.agent } : {}),
				dryRun: flags["dry-run"] === true,
			};
			const api = await daemon();
			const installed = api
				? ((await api.post(`/catalogs/${encodeURIComponent(catalogId)}/install`, payload)) as any)
				: await installFromCatalog(cfg, catalogId, pluginName, payload);
			if (flags.json === true) return out(installed);
			if (installed.mode === "agent") {
				const r = installed.result;
				return out(
					[
						`${r.dryRun ? "Dry run: would import" : "Installed"} agent ${r.id} from ${catalogId}/${pluginName} (workspace: ${r.workspace}).`,
						`  skills: ${some(r.skills)} · MCP servers: ${some(r.mcpServers)}`,
						...(r.lockedSkills?.length
							? [`  locked skills: ${r.lockedSkills.map((s: any) => `${s.name} (${s.source}${s.commit ? `@${s.commit.slice(0, 7)}` : s.ref ? `@${s.ref}` : ""})`).join(", ")}`]
							: []),
						...(r.missingEnv?.length ? [`  missing .env keys: ${r.missingEnv.join(", ")}`] : []),
						...(r.warnings?.length ? r.warnings.map((w: string) => `  warning: ${w}`) : []),
					].join("\n"),
				);
			}
			const r = installed.result;
			return out(
				[
					`${r.dryRun ? "Dry run: would attach" : "Attached"} plugin ${r.plugin} from ${catalogId} to agent ${r.agentId}.`,
					`  skills: ${some(r.skills)} · MCP servers: ${some(r.mcpServers)}`,
					...(r.lockedSkills?.length
						? [`  locked skills: ${r.lockedSkills.map((s: any) => `${s.name} (${s.source}${s.commit ? `@${s.commit.slice(0, 7)}` : s.ref ? `@${s.ref}` : ""})`).join(", ")}`]
						: []),
					...(r.missingEnv?.length ? [`  missing .env keys: ${r.missingEnv.join(", ")}`] : []),
					...(r.warnings?.length ? r.warnings.map((w: string) => `  warning: ${w}`) : []),
				].join("\n"),
			);
		}
		case "status": {
			const agentId = rest[0];
			if (!agentId) throw new Error("usage: pine catalog status <agent> [--refresh] [--diff] [--contents] [--files a,b] [--json]");
			const { inspectCatalogSync } = await import("./catalog-sync.ts");
			const files = typeof flags.files === "string" ? flags.files.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
			const api = await daemon();
			let st: any;
			if (api) {
				const qs = new URLSearchParams();
				if (flags.refresh === true) qs.set("refresh", "1");
				if (flags.diff === true) qs.set("diff", "1");
				if (flags.contents === true) qs.set("contents", "1");
				if (files?.length) qs.set("files", files.join(","));
				const suffix = qs.toString() ? `?${qs.toString()}` : "";
				st = await api.get(`/catalogs/agents/${encodeURIComponent(agentId)}/status${suffix}`);
			} else {
				st = await inspectCatalogSync(cfg, agentId, {
					refresh: flags.refresh === true,
					includeDiff: flags.diff === true,
					includeContents: flags.contents === true,
					...(files?.length ? { files } : {}),
				});
			}
			if (flags.json === true) return out(st);
			const lines = [
				`Agent: ${st.agentId}`,
				`Origin: ${st.origin.catalog ? `${st.origin.catalog}/` : ""}${st.origin.plugin}${st.origin.version ? `@${st.origin.version}` : ""} (${st.origin.source})`,
				`Commits: base ${st.origin.commit ? st.origin.commit.slice(0, 7) : "none"} · upstream ${st.upstreamCommit ? st.upstreamCommit.slice(0, 7) : "unknown"}${st.upToDate ? " (up to date)" : ""}`,
				...(st.upstreamError ? [`Upstream error: ${st.upstreamError}`] : []),
			];
			const changed = (st.files ?? []).filter((f: any) => f.state !== "unchanged" || files?.length);
			if (!changed.length) {
				lines.push("Tracked files: all unchanged.");
			} else {
				for (const f of changed) {
					lines.push(`  ${f.state.padEnd(16)} ${f.path} [${f.area}]`);
					if (f.localDiff) lines.push(f.localDiff.trimEnd());
					if (f.upstreamDiff) lines.push(f.upstreamDiff.trimEnd());
				}
			}
			if (st.untrackedWorkspaceFiles?.length) {
				lines.push(`Untracked workspace candidates: ${st.untrackedWorkspaceFiles.join(", ")}`);
			}
			return out(lines.join("\n"));
		}
		case "sync-base": {
			const agentId = rest[0];
			if (!agentId) throw new Error("usage: pine catalog sync-base <agent> [--refresh] [--sync-skills] [--json]");
			const { advanceCatalogBase } = await import("./catalog-sync.ts");
			const payload = { refresh: flags.refresh === true, syncSkills: flags["sync-skills"] === true };
			const api = await daemon();
			const res = api
				? ((await api.post(`/catalogs/agents/${encodeURIComponent(agentId)}/sync-base`, payload)) as any)
				: await advanceCatalogBase(cfg, agentId, payload);
			if (flags.json === true) return out(res);
			return out(
				`Advanced origin-base for "${res.agentId}" (${res.previousCommit ? res.previousCommit.slice(0, 7) : "none"} -> ${res.origin.commit ? res.origin.commit.slice(0, 7) : "latest"})${res.skillsUpdated ? " and synced skills/" : ""}.`,
			);
		}
		case "stage-upstream": {
			const agentId = rest[0];
			const outDir = typeof flags.out === "string" ? flags.out : undefined;
			if (!agentId || !outDir) throw new Error("usage: pine catalog stage-upstream <agent> --out <dir> [--no-local] [--files a,b] [--json]");
			const { stageUpstreamBundle } = await import("./catalog-sync.ts");
			const files = typeof flags.files === "string" ? flags.files.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
			const payload = {
				outDir,
				includeLocal: flags["no-local"] !== true,
				...(files?.length ? { files } : {}),
			};
			const api = await daemon();
			const res = api
				? ((await api.post(`/catalogs/agents/${encodeURIComponent(agentId)}/stage-upstream`, payload)) as any)
				: await stageUpstreamBundle(cfg, agentId, outDir, payload);
			if (flags.json === true) return out(res);
			return out(
				[
					`Staged upstream bundle for "${res.agentId}" (${res.pluginName}${res.version ? `@${res.version}` : ""}) at ${res.outDir}.`,
					`  files (${res.files.length}): ${res.files.join(", ")}`,
					`  overlayed local: ${res.overlayedLocal.join(", ") || "none"}`,
				].join("\n"),
			);
		}
		case "p2p": {
			const action = rest.shift() ?? "list";
			const api = await daemon();
			if (!api) throw new Error("pine daemon is not running; start pine first to query P2P catalogs");
			if (action === "list" || action === "refresh") {
				const body: Record<string, unknown> = {};
				if (typeof flags.kind === "string") body.sourceKind = flags.kind;
				if (typeof flags.source === "string") body.sourceId = flags.source;
				const snap = (action === "refresh" || flags.refresh === true
					? await api.post("/catalogs/p2p/refresh", body)
					: await api.get("/catalogs/p2p")) as any;
				if (flags.json === true) return out(snap);
				if (!snap.sources?.length) return out("No paired peers or active shared rooms.");
				const lines: string[] = [];
				for (const s of snap.sources) {
					const status = s.online ? "online" : "offline";
					lines.push(`${s.kind}:${s.id} (${s.name}) [${status}]${s.error ? ` — ${s.error}` : ""}`);
					for (const e of s.entries ?? []) {
						const caps = [e.canInvoke ? "invoke" : "read-only", ...(e.exportable ? ["exportable"] : [])].join(", ");
						lines.push(`  - ${e.agentId} (${caps}): ${e.card?.description || ""}`);
					}
				}
				return out(lines.join("\n"));
			}
			if (action === "invoke") {
				const target = rest.shift();
				const prompt = rest.join(" ").trim();
				if (!target || !prompt) throw new Error("usage: pine catalog p2p invoke <peer|share>:<sourceId>/<agentId> <prompt> [--json]");
				const m = /^(peer|share):([^/]+)\/(.+)$/.exec(target);
				if (!m) throw new Error('target must be "<peer|share>:<sourceId>/<agentId>"');
				const res = (await api.post("/catalogs/p2p/invoke", {
					sourceKind: m[1],
					sourceId: m[2],
					agentId: m[3],
					prompt,
				})) as any;
				if (flags.json === true) return out(res);
				const parts = (res.task?.artifacts ?? []).flatMap((a: any) => a.parts ?? []);
				const text = parts.map((p: any) => p.text ?? (p.data !== undefined ? JSON.stringify(p.data, null, 2) : "")).filter(Boolean).join("\n\n");
				return out(`[${res.task?.status?.state ?? "unknown"}] ${text || "(no output)"}`);
			}
			if (action === "clone") {
				const target = rest.shift();
				if (!target) throw new Error("usage: pine catalog p2p clone <peer|share>:<sourceId>/<agentId> [--id <id>] [--dry-run] [--json]");
				const m = /^(peer|share):([^/]+)\/(.+)$/.exec(target);
				if (!m) throw new Error('target must be "<peer|share>:<sourceId>/<agentId>"');
				const res = (await api.post("/catalogs/p2p/clone", {
					sourceKind: m[1],
					sourceId: m[2],
					agentId: m[3],
					...(typeof flags.id === "string" ? { id: flags.id } : {}),
					dryRun: flags["dry-run"] === true,
				})) as any;
				if (flags.json === true) return out(res);
				return out(
					res.dryRun
						? `Dry run: would clone "${res.remoteAgent}" as "${res.id}" (${res.bytes} bytes, sha256 ${res.sha256.slice(0, 12)}).`
						: `Cloned "${res.remoteAgent}" from ${res.sourceKind}:${res.sourceId} as "${res.id}" (${res.workspace}).`,
				);
			}
			throw new Error("usage: pine catalog p2p [list | refresh | invoke <kind:source/agent> <prompt> | clone <kind:source/agent> [--id <id>] [--dry-run]]");
		}
		case "validate": {
			return catalogValidateCommand(rest[0], flags.json === true, out);
		}
		case "export-ard": {
			const dir = rest[0] ?? ".";
			const publisher = typeof flags.publisher === "string" ? flags.publisher : "";
			const bundleBaseUrl = typeof flags["bundle-base-url"] === "string" ? flags["bundle-base-url"] : "";
			if (!publisher || !bundleBaseUrl) {
				throw new Error("usage: pine catalog export-ard [dir] --publisher <domain> --bundle-base-url <https://...> [--out <file>]");
			}
			const { inspectCatalogDir } = await import("./agent-catalog.ts");
			const { generateAiCatalogDocument } = await import("./ard-catalog.ts");
			const snap = inspectCatalogDir(path.resolve(dir));
			const doc = generateAiCatalogDocument({
				publisher,
				...(typeof flags.host === "string" ? { host: flags.host } : {}),
				bundleBaseUrl,
				entries: snap.entries.filter((e) => !e.error),
			});
			const serialized = `${JSON.stringify(doc, null, 2)}\n`;
			if (typeof flags.out === "string" && flags.out.trim()) {
				const outPath = path.resolve(flags.out.trim());
				fs.mkdirSync(path.dirname(outPath), { recursive: true });
				fs.writeFileSync(outPath, serialized, "utf8");
				return out(`Wrote AI Catalog v${doc.specVersion} (${doc.entries.length} entries) to ${outPath}.`);
			}
			return out(doc);
		}
		default:
			throw new Error("usage: pine catalog list | add <source> [--id <id>] [--name <name>] [--ard] [--refresh] | remove <id> | enable|disable <id> | refresh [id] | install <catalog> <plugin> [--mode agent|attach] [--id <id>] [--agent <id>] [--dry-run] | validate [dir] | status <agent> [--refresh] [--diff] | sync-base <agent> [--refresh] [--sync-skills] | stage-upstream <agent> --out <dir> | p2p [list|refresh|invoke|clone] | export-ard [dir] --publisher <domain> --bundle-base-url <https://...>");
	}
}

const when = (ts: number) => new Date(ts).toLocaleString("sv-SE");
const line = (e: any) => `${when(e.ts)}  #${String(e.id).padEnd(5)} ${e.topic.padEnd(34)} ${e.trust === "owner" ? "owner    " : "untrusted"} ${e.source.padEnd(14)} ${JSON.stringify(e.payload).slice(0, 160)}`;

/** Offline listings also include reminders. Looking at a new home must not create or migrate a database. */
async function readReminders(cfg: PineConfig): Promise<void> {
	const file = path.join(cfg.dataDir, "pine.db");
	if (!fs.existsSync(file)) return;
	const { DatabaseSync } = await import("node:sqlite");
	const { Kv } = await import("./store.ts");
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		restoreReminders(cfg, new Kv(db), (message) => console.warn(message));
	} finally {
		db.close();
	}
}

/** pine agent list | add | remove: with a running daemon through it, without one in the files. */
async function agentCommand(cfg: PineConfig, argv: string[], out: (v: unknown) => void): Promise<void> {
	const { applyAgentChange, checkAgentChange, eraseAgent, holdingsOf, renameAgent } = await import("./admin.ts");
	const { AGENT_TOOLS, checkNewAgent, createAgent, instructionsWith } = await import("./agent-admin.ts");
	const { flags, rest, multi } = parseArgs(argv.filter((a, i, all) => !(a === "--home" || all[i - 1] === "--home")));
	const sub = rest.shift() ?? "list";
	if (sub === "list" || sub === "remove") await readReminders(cfg);
	const some = (list: string[]) => list.join(", ") || "none";
	// A running daemon does it at once, for the sessions and sources that are live. Without one the files are changed.
	// The daemon of THIS home: one that answers on the port and takes this home's token. Another
	// pine can be listening there (a second home with the same port), and it is not to be touched.
	const daemon = async () => {
		try {
			const api = client(cfg);
			if (!(await reachable(`${api.base}/health`, 5000))) return undefined;
			await api.get("/status");
			return api;
		} catch {
			return undefined;
		}
	};
	const main = mainAgentId(cfg);
	switch (sub) {
		case "list": {
			for (const a of [cfg.agents[main], ...Object.values(cfg.agents).filter((x) => x.id !== main)]) {
				const has = holdingsOf(cfg, a.id);
				out(`${a.id}${a.name ? ` "${a.name}"` : ""}${a.id === main ? " (main)" : ""}: ${purposeOf(a) || "no purpose given"}\n    model ${a.model ?? `${cfg.defaults.model ?? "none"} (the default)`} · reasoning ${a.thinking} · mode ${a.mode} · reach ${unsandboxed(levelOf(a)) ? "your account + network (no sandbox)" : `the agent's own folders (sandbox)${a.sandbox.network ? " + network" : ""}`}\n    conversations: ${some(has.conversations)} · sources: ${some(has.sources)} · MCP servers: ${some(has.servers)} · schedules: ${some(has.schedules)} · skills: ${some(has.skills)}${has.routes.length ? ` · routes: ${has.routes.join(", ")}` : ""} · ${has.files} file${has.files === 1 ? "" : "s"} in ${a.workspace}`);
			}
			return;
		}
		case "add": {
			const id = rest[0];
			const usage = 'usage: pine agent add <id> [--description "what it is for"] [--instructions "..." | --instructions-file <file>] [--model provider/model] [--tools read,bash,...] [--notify | --no-notify]';
			const fromFile = typeof flags["instructions-file"] === "string" ? fs.readFileSync(expandHome(flags["instructions-file"]), "utf8") : undefined;
			// What it is for is the first paragraph of its instructions; without instructions it is all they say, and it keeps the file itself from then on.
			const instructions = instructionsWith(id ?? "", flags.description, fromFile ?? flags.instructions);
			if (!id || !instructions) throw new Error(usage);
			const tools = typeof flags.tools === "string" ? flags.tools.split(",").map((t) => t.trim()).filter(Boolean) : undefined;
			if (flags.notify !== undefined && flags["no-notify"] !== undefined) throw new Error("give --notify or --no-notify, not both");
			const notify = flags.notify === true ? true : flags["no-notify"] === true ? false : undefined;
			const spec = { id, ...(typeof flags.name === "string" ? { name: flags.name } : {}), instructions, model: typeof flags.model === "string" ? flags.model : undefined, tools, ...(notify !== undefined ? { notify } : {}) };
			checkNewAgent(cfg, spec);
			const api = await daemon();
			const workspace = api ? ((await api.post("/agents", spec)) as any).workspace : createAgent(cfg, spec).workspace;
			return out(`Created the agent ${id} (tools: ${(tools ?? AGENT_TOOLS).join(", ")}). The agent's workspace is ${workspace}.${api ? ` Talk to it with: pine send ${id} "..."` : " It is there when pine is started."}`);
		}
		case "update": {
			const id = rest[0];
			const cleanupFlag = (v: unknown): Record<string, unknown> | undefined => {
				if (v === undefined) return undefined;
				try {
					const read = JSON.parse(String(v));
					if (read && typeof read === "object" && !Array.isArray(read)) return read;
				} catch {
					// said below
				}
				throw new Error(`--cleanup takes JSON with what changes, for example --cleanup '{"conversationDays": 3, "folders": {"audio": 2}}'`);
			};
			const usage = 'usage: pine agent update <id> [--name "Pine Bot"|none] [--color #rrggbb|none] [--initials AB|none] [--shape pine|cloud|...|none] [--material flat|plush|sticker|matrix|none] [--expression natural|smile|...|none] [--scroll top|follow|default] [--notify | --no-notify] [--instructions "..." | --instructions-file <file>] [--soul "..." | --soul-file <file>] [--tooling "..." | --tooling-file <file>] [--model provider/model|default] [--thinking off|minimal|low|medium|high|xhigh|max] [--mode auto|safe|manual|bypass|plan|default] [--tools read,bash,...] [--delegates id,id|*] [--network | --no-network] [--read /path,/path] [--write /path] [--forget /path] [--listen topic,topic|none] [--allow-when-tainted pat,pat|none] [--unattended-approval deny|ask|default] [--standard-skills on|off|default] [--subagent-wait agent|always|never|default] [--cleanup \'{...}\']';
			if (!id) throw new Error(usage);
			const agent = cfg.agents[id];
			if (!agent) throw new Error(`there is no agent "${id}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
			const str = (v: unknown) => (typeof v === "string" ? v : undefined);
			const list = (v: unknown) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
			const fromFile = typeof flags["instructions-file"] === "string" ? fs.readFileSync(expandHome(flags["instructions-file"]), "utf8") : undefined;
			if (flags.description !== undefined) throw new Error("what an agent is for is the first paragraph of the agent's instructions (AGENTS.md in the agent's workspace): change it with --instructions or --instructions-file");
			const change = {
				name: str(flags.name),
				color: str(flags.color),
				initials: str(flags.initials),
				shape: str(flags.shape),
				material: str(flags.material),
				expression: str(flags.expression),
				scroll: str(flags.scroll),
				notify: typeof flags.notify === "boolean" ? flags.notify : undefined,
				instructions: fromFile ?? str(flags.instructions),
				soul: typeof flags["soul-file"] === "string" ? fs.readFileSync(expandHome(flags["soul-file"]), "utf8") : str(flags.soul),
				tooling: typeof flags["tooling-file"] === "string" ? fs.readFileSync(expandHome(flags["tooling-file"]), "utf8") : str(flags.tooling),
				model: str(flags.model),
				thinking: str(flags.thinking),
				mode: str(flags.mode),
				tools: list(flags.tools),
				delegates: list(flags.delegates),
				network: typeof flags.network === "boolean" ? flags.network : undefined,
				read: list(flags.read),
				write: list(flags.write),
				forget: list(flags.forget),
				listen: flags.listen === "none" ? [] : list(flags.listen),
				allowWhenTainted: flags["allow-when-tainted"] === "none" ? [] : list(flags["allow-when-tainted"]),
				unattendedApproval: str(flags["unattended-approval"]),
				standardSkills: flags["standard-skills"],
				subagentWait: str(flags["subagent-wait"]),
				cleanup: cleanupFlag(flags.cleanup),
			};
			const api = await daemon();
			if (api) {
				const r = (await api.post(`/agents/${encodeURIComponent(id)}/update`, change)) as { lines: string[]; warnings: string[] };
				return out(`Updated the agent ${id}; the change applies from the next message on:\n${r.lines.map((l) => `  ${l}`).join("\n")}${r.warnings.length ? `\nNote: ${r.warnings.join("; ")}` : ""}`);
			}
			// Without a daemon the files are changed; a model change is left to the running pine, which can check the model exists.
			if (change.model !== undefined && change.model !== "default" && change.model !== "") throw new Error(`changing the model needs a running daemon, which checks that "${change.model}" exists. Start it with "pine start" and run this again, or set "model" in ${path.join(agent.dir, "agent.json")} by hand.`);
			const checked = checkAgentChange(cfg, agent, change, []);
			applyAgentChange(cfg, agent, checked);
			return out(`Updated the agent ${id} (it is there when pine is started):\n${checked.lines.map((l) => `  ${l}`).join("\n")}${checked.warnings.length ? `\nNote: ${checked.warnings.join("; ")}` : ""}`);
		}
		case "remove": {
			const id = rest[0];
			if (!id) throw new Error("usage: pine agent remove <id> [--keep-files] [--yes]");
			const agent = cfg.agents[id];
			if (!agent) throw new Error(`there is no agent "${id}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
			if (id === main) throw new Error(`${id} is the main agent: it administers pine and cannot be removed`);
			const has = holdingsOf(cfg, id);
			const keep = flags["keep-files"] === true;
			out(`${id}: ${purposeOf(agent) || "no purpose given"}\nWith it go: conversations: ${some(has.conversations)}; event sources: ${some(has.sources)}; MCP servers: ${some(has.servers)}; schedules: ${some(has.schedules)}; skills: ${some(has.skills)}; routes that wake it: ${some(has.routes)}\n${keep ? `Its folder is kept: moved to ${path.join(cfg.home, "removed")} (${has.files} file${has.files === 1 ? "" : "s"} in the agent's workspace).` : `Its folder ${agent.dir} is deleted, with ${has.files} file${has.files === 1 ? "" : "s"} in the agent's workspace and everything said to the agent. This cannot be undone.`}${has.outside ? `\nIts workspace ${agent.workspace} lies outside pine's home and is left as it is.` : ""}`);
			if (flags.yes !== true) {
				if (!process.stdin.isTTY) throw new Error("not removed: this asks before it deletes. Run it in a terminal, or add --yes");
				const readline = await import("node:readline");
				const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
				const answer = await new Promise<string>((resolve) => rl.question(`Remove the agent ${id}? [y/N] `, resolve));
				rl.close();
				if (!/^y(es)?$/i.test(answer.trim())) return out("Not removed.");
			}
			const api = await daemon();
			let gone: { kept?: string; problem?: string };
			if (api) gone = (await api.post(`/agents/${encodeURIComponent(id)}/erase`, { agent: id, keepFiles: keep })) as any;
			else {
				const { Kv, openDb, TaskStore } = await import("./store.ts");
				const { Boards } = await import("./boards.ts");
				const db = openDb(cfg.dataDir);
				try {
					gone = eraseAgent(cfg, { kv: new Kv(db), tasks: new TaskStore(db), boards: new Boards(db) }, id, keep);
				} finally {
					db.close();
				}
			}
			if (gone.problem) throw new Error(`the agent ${id} is taken out, but what is left of the configuration does not load: ${gone.problem}\nIts folder was kept at ${gone.kept}. Run "pine check".`);
			return out(`Removed the agent ${id}.${gone.kept ? ` The agent's folder is kept at ${gone.kept}.` : ""}`);
		}
		case "rename": {
			const [id, to] = rest;
			if (!id || !to) throw new Error("usage: pine agent rename <id> <new-id>");
			if (!cfg.agents[id]) throw new Error(`there is no agent "${id}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
			const api = await daemon();
			let done: { routes: string[]; addresses: string[]; problem?: string };
			if (api) done = (await api.post(`/agents/${encodeURIComponent(id)}/id`, { agent: id, to })) as any;
			else {
				const { Kv, openDb, TaskStore } = await import("./store.ts");
				const { Boards } = await import("./boards.ts");
				const db = openDb(cfg.dataDir);
				try {
					done = renameAgent(cfg, { kv: new Kv(db), tasks: new TaskStore(db), boards: new Boards(db) }, id, to);
				} finally {
					db.close();
				}
			}
			if (done.problem) throw new Error(`the agent ${id} is called ${to} now, but the configuration does not load: ${done.problem}\nRun "pine check".`);
			return out(`Renamed the agent ${id} to ${to}.${done.routes.length ? ` Routes that name it: ${done.routes.join(", ")}.` : ""}${done.addresses.length ? ` The webhook address${done.addresses.length === 1 ? " is" : "es are"} now ${done.addresses.join(", ")}: give ${done.addresses.length === 1 ? "it" : "them"} to whoever calls ${done.addresses.length === 1 ? "it" : "them"}.` : ""}`);
		}
		case "export": {
			const [id, outDir, ...extra] = rest;
			const usage = "usage: pine agent export <id> <out-dir> [--include <path...>] [--include-memory] [--json]";
			if (!id || !outDir) throw new Error(usage);
			if (flags.include === true) throw new Error("--include takes one or more workspace-relative paths");
			const includeFromFlags = (multi.include ?? []).flatMap((v) => v.split(",").map((s) => s.trim()).filter(Boolean));
			if (extra.length && !includeFromFlags.length) throw new Error(usage);
			const include = [...includeFromFlags, ...extra];
			const { exportAgentBundle } = await import("./agent-bundle.ts");
			const res = await exportAgentBundle(cfg, id, outDir, {
				include: include.length ? include : undefined,
				includeMemory: flags["include-memory"] === true,
			});
			if (flags.json === true) return out(res);
			return out(
				[
					`Exported agent ${res.agentId} to ${res.outDir} (${res.manifest.name}@${res.manifest.version}).`,
					`  skills: ${some(res.skills)} · MCP servers: ${some(res.mcpServers)} · workspace files: ${res.workspaceFiles.length}${res.includedFiles.length ? ` · included files: ${res.includedFiles.length}` : ""}`,
					...(res.requiredEnv.length ? [`  required env: ${res.requiredEnv.join(", ")}`] : []),
				].join("\n"),
			);
		}
		case "import": {
			const source = rest[0];
			const usage = "usage: pine agent import <dir-or-git> [--id <id>] [--dry-run] [--json]";
			if (!source) throw new Error(usage);
			if (flags.id === true) throw new Error("--id takes an agent id");
			const { importAgentBundle } = await import("./agent-bundle.ts");
			const res = await importAgentBundle(cfg, source, {
				id: typeof flags.id === "string" ? flags.id : undefined,
				dryRun: flags["dry-run"] === true,
			});
			if (flags.json === true) return out(res);
			const disabledParts = [
				...(res.disabledItems.sources.length ? [`sources: ${res.disabledItems.sources.join(", ")}`] : []),
				...(res.disabledItems.routes.length ? [`routes: ${res.disabledItems.routes.join(", ")}`] : []),
				...(res.disabledItems.schedules.length ? [`schedules: ${res.disabledItems.schedules.join(", ")}`] : []),
			];
			return out(
				[
					`${res.dryRun ? "Dry run: would import" : "Imported"} agent ${res.id} (workspace: ${res.workspace}).`,
					`  skills: ${some(res.skills)} · MCP servers: ${some(res.mcpServers)}`,
					...(res.lockedSkills?.length
						? [`  locked skills: ${res.lockedSkills.map((s) => `${s.name} (${s.source}${s.commit ? `@${s.commit.slice(0, 7)}` : s.ref ? `@${s.ref}` : ""})`).join(", ")}`]
						: []),
					...(res.missingEnv.length ? [`  missing .env keys: ${res.missingEnv.join(", ")}`] : []),
					...(disabledParts.length ? [`  imported disabled: ${disabledParts.join(" · ")}`] : []),
					...(res.warnings?.length ? res.warnings.map((w) => `  warning: ${w}`) : []),
				].join("\n"),
			);
		}
		default:
			throw new Error("usage: pine agent list | add <id> --instructions ... | update <id> --model ... | rename <id> <new-id> | remove <id> [--keep-files] [--yes] | export <id> <out-dir> [--include <path...>] [--include-memory] | import <dir-or-git> [--id <id>] [--dry-run]");
	}
}

/** pine mcp list | add | remove | login | logout */
async function mcpCommand(cfg: PineConfig, argv: string[], out: (v: unknown) => void): Promise<void> {
	const { addServer, findServer, listServers, piMcp, removeServer, serverStates, updateServer } = await import("./mcp-config.ts");
	// Everything after "--" is the command line of a local server.
	const dashes = argv.indexOf("--");
	const command = dashes >= 0 ? argv.slice(dashes + 1) : [];
	const { flags, rest } = parseArgs((dashes >= 0 ? argv.slice(0, dashes) : argv).filter((a, i, all) => !(a === "--home" || all[i - 1] === "--home")));
	const sub = rest.shift() ?? "list";
	const agent = typeof flags.agent === "string" ? flags.agent : undefined;
	// A running daemon applies the change at once; without one the files are edited and it applies at the next start.
	const live = async (body: unknown): Promise<boolean> => {
		try {
			const api = client(cfg);
			if (!(await reachable(`${api.base}/health`, 5000))) return false;
			await api.post("/mcp", body);
			return true;
		} catch (e) {
			if (e instanceof Error && !/no daemon|fetch failed|HTTP 404|not found|aborted|timeout/i.test(e.message)) throw e;
			return false;
		}
	};
	switch (sub) {
		case "list": {
			const servers = listServers(cfg);
			if (!servers.length) return out("no MCP servers configured");
			const states = flags.offline ? {} : await serverStates(cfg);
			for (const s of servers) out(`${s.name.padEnd(14)} ${(s.enabled ? (states[s.name] ?? (s.remote ? "?" : "local")) : "disabled").padEnd(16)} ${s.scope === "global" ? `all: ${s.agents.join(", ") || "nobody"}` : s.session ? `only the conversation ${s.session} of ${s.scope}` : `only ${s.scope}`}\n${" ".repeat(15)}${s.target}${s.taints ? "  [outside content]" : ""}${s.approve !== "never" ? `  [approval: ${s.approve}]` : ""}${s.allowTools?.length ? `  [allow: ${s.allowTools.join(", ")}]` : ""}`);
			return;
		}
		case "add": {
			const name = rest[0];
			const url = rest[1];
			if (!name || (!url && !command.length)) throw new Error("usage: pine mcp add <name> <https-url> [--agent id] [--description text] [--taints] [--approve always|tainted] [--exposure direct|codemode|deferred|hidden] [--timeout seconds]\n       pine mcp add <name> [--agent id] -- <command> [args...]");
			const server: any = url ? { url } : { command: command[0], args: command.slice(1) };
			if (typeof flags.description === "string") server.description = flags.description;
			if (flags.taints === true) server.taints = true;
			if (flags.timeout !== undefined) {
				if (!(Number(flags.timeout) > 0)) throw new Error("--timeout takes a number of seconds, for example --timeout 180");
				server.timeout = Number(flags.timeout);
			}
			if (typeof flags.approve === "string") server.approve = flags.approve;
			if (typeof flags.exposure === "string") server.exposure = flags.exposure;
			if (!(await live({ name, server, agent }))) addServer(cfg, name, server, agent);
			out(`Added "${name}" ${agent ? `for agent ${agent}` : "for all agents"}.${url ? ` If it requires sign-in: pine mcp login ${name}` : ""}`);
			return;
		}
		case "approve": {
			const [name, mode] = rest;
			if (!name || !["never", "tainted", "always"].includes(mode ?? "")) throw new Error("usage: pine mcp approve <name> <never|tainted|always> [--allow-tools t1,t2|none] [--agent id]");
			const allowTools = flags["allow-tools"] === undefined ? undefined : flags["allow-tools"] === "none" ? [] : String(flags["allow-tools"]).split(",").map((x) => x.trim()).filter(Boolean);
			const body: Record<string, unknown> = { name, agent, update: true, approve: mode, ...(allowTools !== undefined ? { allowTools } : {}) };
			if (!(await live(body)) && !updateServer(cfg, name, { approve: mode as "never" | "tainted" | "always", ...(allowTools !== undefined ? { allowTools } : {}) }, agent)) throw new Error(`no server "${name}"${agent ? ` on agent ${agent}` : " in pine.json"}`);
			return out(`Updated "${name}" approval to ${mode}${allowTools !== undefined ? ` (allowTools: ${allowTools.join(", ") || "none"})` : ""}.`);
		}
		case "remove": {
			if (!rest[0]) throw new Error("usage: pine mcp remove <name> [--agent id]");
			if (!(await live({ name: rest[0], agent, remove: true })) && !removeServer(cfg, rest[0], agent)) throw new Error(`no server "${rest[0]}"${agent ? ` on agent ${agent}` : " in pine.json"}`);
			return out(`Removed "${rest[0]}".`);
		}
		case "login":
		case "logout": {
			const name = rest[0];
			const server = name ? findServer(cfg, name, agent) : undefined;
			if (!name || !server) throw new Error(name ? `no server "${name}". pine mcp list shows what is configured.` : `usage: pine mcp ${sub} <name>`);
			if (!server.url) throw new Error(`"${name}" is a local server; only remote servers have a sign-in`);
			const { code } = await piMcp(cfg, { [name]: server }, [sub, name]);
			if (code === 0 && sub === "login") {
				// Sessions that started before the sign-in do not have the server's tools yet.
				try {
					await client(cfg).post("/mcp/refresh");
				} catch {
					// No daemon running: nothing to refresh.
				}
			}
			process.exitCode = code;
			return;
		}
		default:
			throw new Error(`unknown: pine mcp ${sub}. Use list, add, remove, login or logout.`);
	}
}

/**
 * Download the Chromium build the bundled browser tools drive. It has to match the Playwright
 * version pine ships with, so that copy's own installer is used. Quick when it is there already.
 */
async function installBrowser(): Promise<number> {
	const { spawnSync } = await import("node:child_process");
	const { createRequire } = await import("node:module");
	const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright-core")), "cli.js");
	return spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: "inherit" }).status ?? 1;
}

const COMMANDS = new Set(["acp", "agent", "agents", "approvals", "approve", "browser-install", "cancel", "check", "chrome", "deny", "dev-model", "emit", "events", "extensions", "help", "init", "kill", "killall", "list", "login", "logout", "manual", "mcp", "mode", "model", "peer", "permissions", "reset", "schedules", "send", "service", "skills", "source", "sources", "start", "state", "status", "storage", "subscribe", "task", "tasks", "tui", "unsubscribe", "update", "version"]);

/** Whether a first argument means a folder to open: something written as a path, or the name of a folder here that is not a command. */
function folderArgument(word: string | undefined, cwd = process.cwd()): string | undefined {
	if (!word || COMMANDS.has(word)) return undefined;
	const full = path.resolve(cwd, expandHome(word));
	const isDir = (() => {
		try {
			return fs.statSync(full).isDirectory();
		} catch {
			return false;
		}
	})();
	if (isDir) return full;
	// Written as a path but not there: an error about the folder says more than "unknown command".
	if (/^(\.{1,2}|~)($|\/)|\//.test(word)) throw new Error(`${word} is not a folder`);
	return undefined;
}

const report = (text: string) => console.error(cliOutput(text, !!process.stderr.isTTY));

/** One misbehaving extension or MCP client must not take every agent down with it. */
function reportDaemonErrors(): void {
	process.on("unhandledRejection", (e) => report(`${new Date().toISOString()} ERROR [pine] unhandled rejection: ${e instanceof Error ? (e.stack ?? e.message) : e}`));
	process.on("uncaughtException", (e) => report(`${new Date().toISOString()} ERROR [pine] uncaught exception: ${e.stack ?? e.message}`));
}

/** Signals and the service's input closing can arrive together. Stop only once. */
function stopOnSignal(close: () => Promise<void>, announce = false): () => void {
	let stopping = false;
	const stop = (sig?: string) => {
		if (stopping) return;
		stopping = true;
		if (announce && sig) report(`\n${sig} received, stopping`);
		setTimeout(() => process.exit(1), 10_000).unref();
		void close().then(() => process.exit(0), (e) => {
			report(String(e));
			process.exit(1);
		});
	};
	process.on("SIGINT", () => stop("SIGINT"));
	process.on("SIGTERM", () => stop("SIGTERM"));
	return () => stop();
}

async function main(): Promise<void> {
	const { flags, rest } = parseArgs(process.argv.slice(2));
	let cmd = rest.shift();
	// "pine --ssh <host>": the terminal UI on another machine's pine. A folder after it is one there,
	// so it is not looked for here, and this computer's pine home is not needed.
	// "pine peer add|update ... --ssh <host>" uses --ssh for the peer's SSH host instead.
	const peerSshCommand = cmd === "peer" && (rest[0] === "add" || rest[0] === "update");
	if (flags.ssh !== undefined && flags.ssh !== false && !peerSshCommand) {
		if (typeof flags.ssh !== "string") throw new Error("--ssh takes the machine, as you would write it after ssh: pine --ssh <host>");
		const words = cmd === "tui" ? rest : cmd === undefined ? [] : [cmd, ...rest];
		if (words.length > 1 || (words[0] !== undefined && COMMANDS.has(words[0]))) throw new Error(`--ssh opens the terminal UI on that machine's pine. A command is run there: ssh ${flags.ssh} pine ${words.join(" ")}`);
		if (typeof flags.home === "string") throw new Error("--home names a pine home on this computer; the other machine's pine uses the home there");
		if (flags.worktree !== undefined && flags.worktree !== false && !words[0]) throw new Error("--worktree goes with a folder: pine --ssh <host> <folder> --worktree [name]");
		const { runRemoteTui } = await import("./tui/run.ts");
		return runRemoteTui(flags.ssh, { folder: words[0], worktree: typeof flags.worktree === "string" ? flags.worktree : flags.worktree === true ? true : undefined });
	}
	// "pine ." and "pine ~/dev/project" open the terminal UI with a tab on that folder.
	let folder = folderArgument(cmd);
	if (folder) cmd = "tui";
	else if (cmd === "tui") folder = folderArgument(rest[0]);
	const home = path.resolve(expandHome(typeof flags.home === "string" ? flags.home : defaultHome()));
	const out = (v: unknown) => console.log(cliOutput(v, !!process.stdout.isTTY));

	if (cmd === "help" || flags.help || (!cmd && !process.stdout.isTTY)) return out(HELP);

	if (cmd === "manual") {
		// The same search the agents use, for you and for trying out what they would find.
		const manual = pineManual(path.join(PINE_ROOT, "docs"));
		if (typeof flags.read === "string") return out(showRead(manual, flags.read.split(",")));
		if (!rest.length) return out(`The parts of pine's manual. Search it (pine manual telegram pairing), or read a part (pine manual --read source-types#telegram).\n${manual.contents()}`);
		return out(showSearch(manual, [rest.join(" ")]));
	}


	if (cmd === "init") {
		const target = path.resolve(expandHome(rest[0] ?? home));
		fs.mkdirSync(target, { recursive: true, mode: 0o700 });
		fs.chmodSync(target, 0o700);
		// A home from before instructions moved into the workspace keeps them where they are: with
		// a second AGENTS.md in the workspace the agent would have both.
		const kept: string[] = [];
		const skip = (dst: string) => {
			const old = path.join(path.dirname(path.dirname(dst)), "AGENTS.md");
			const twice = path.basename(dst) === "AGENTS.md" && path.basename(path.dirname(dst)) === "workspace" && fs.existsSync(old);
			if (twice) kept.push(old);
			return twice;
		};
		// The example's main agent goes to the main agent of the home: a home whose main agent has another
		// name (a new one was called prime for a while) keeps that name for it, and is not given a second one.
		const example = path.join(PINE_ROOT, "examples", "home");
		const created: string[] = [];
		const top = (name: string) => path.join(target, name === ".env.example" ? ".env" : name);
		for (const entry of fs.readdirSync(example, { withFileTypes: true }).filter((e) => e.name !== "agents")) {
			if (entry.isDirectory()) {
				fs.mkdirSync(top(entry.name), { recursive: true });
				created.push(...copyDir(path.join(example, entry.name), top(entry.name), skip));
			} else if (!fs.existsSync(top(entry.name))) {
				fs.copyFileSync(path.join(example, entry.name), top(entry.name));
				fs.chmodSync(top(entry.name), 0o600);
				created.push(top(entry.name));
			}
		}
		const main = (() => {
			try {
				const named = JSON.parse(fs.readFileSync(path.join(target, "pine.json"), "utf8")).main;
				return typeof named === "string" && /^[\w-]+$/.test(named) ? named : "main";
			} catch {
				return "main";
			}
		})();
		const own = path.join(target, "agents", main);
		fs.mkdirSync(own, { recursive: true });
		created.push(...copyDir(path.join(example, "agents", "main"), own, skip));
		out(created.length ? `Created in ${target}:\n${created.map((f) => `  ${path.relative(target, f)}`).join("\n")}` : `${target} already has every example file; nothing changed.`);
		for (const old of kept) out(`\n${path.relative(target, old)} stays where it is: there the agent reads it but cannot change it. To let the agent keep up the instructions itself, move the file to ${path.relative(target, path.join(path.dirname(old), "workspace", "AGENTS.md"))}.`);
		// Everything the built-in tools need comes with it, so that what is set up also works. The
		// browser is the one large piece; a second run finds it there and takes a moment.
		// (PINE_SKIP_DOWNLOADS is for pine's own tests, which must not fetch 600 MB.)
		let noBrowser = 0;
		if (!process.env.PINE_SKIP_DOWNLOADS) {
			out("\nGetting the browser the built-in web tools drive (about 600 MB, once) ...");
			noBrowser = await installBrowser();
		}
		// On Linux the sandbox needs a package and, on some systems, a rule only an administrator
		// can load; the browser needs system libraries. pine says what it would run and does it
		// after one yes; nothing is left to a manual.
		let noSandbox = false;
		if (process.platform === "linux") {
			const { setUpSandbox } = await import("./sandbox-setup.ts");
			noSandbox = !(await setUpSandbox({
				out,
				yes: flags.yes === true,
				confirm: async (question) => {
					if (!process.stdin.isTTY) return undefined;
					const readline = await import("node:readline");
					const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
					const answer = await new Promise<string>((resolve) => rl.question(`${question} [Y/n] `, resolve));
					rl.close();
					return !/^n/i.test(answer.trim());
				},
			}));
		}
		if (noBrowser !== 0) {
			out(`\nThe browser could not be downloaded (exit ${noBrowser}). Everything else is set up; web search and page reading work without it. Run "pine init" again when you are online to get it.`);
			process.exitCode = 1;
			return;
		}
		out(`\nReady. Start with: pine${target === defaultHome() ? "" : ` --home ${target}`}\nIt has no model yet: pine login <provider> for a subscription or an API key, pine acp add <id> for an agent CLI (Antigravity, Gemini CLI, Claude Code, Codex, OpenCode), or pine model add <name> <address> for a server of your own.${noSandbox ? "\nThe sandbox is not set up (see above): until it is, agents get no shell. pine check says where it stands." : ""}`);
		return;
	}

	if (cmd === "browser-install") {
		// (PINE_SKIP_DOWNLOADS is for pine's own tests, which must not fetch 600 MB.)
		if (process.env.PINE_SKIP_DOWNLOADS) return out("Not fetched: PINE_SKIP_DOWNLOADS is set.");
		process.exit(await installBrowser());
	}

	if (cmd === "version" || flags.version === true) {
		const { channelOf, installed, notedChannel } = await import("./update.ts");
		const me = installed();
		const previews = (me.kind === "global" || me.kind === "local") && channelOf(me.version, notedChannel(home)) === "next" ? ", follows previews" : "";
		return out(`pine ${me.version} (${me.kind === "checkout" ? `checkout in ${me.root}` : me.kind === "global" ? "installed with npm" : me.kind === "app" ? "came with the Pine app" : `a dependency in ${me.root}`}${previews})`);
	}

	if (cmd === "update") {
		const { update } = await import("./update.ts");
		process.exit(await update({ check: flags.check === true, out, browser: !process.env.PINE_SKIP_DOWNLOADS, home, channel: flags.next === true ? "next" : flags.release === true ? "release" : undefined }));
	}

	if (cmd === "dev-model") {
		const { startClaudeModel } = await import("./dev/claude-model.ts");
		const server = await startClaudeModel({ port: Number(flags.port ?? 7125), model: typeof flags.model === "string" ? flags.model : "haiku", log: (l) => console.error(`${new Date().toISOString()} ${l}`) });
		out(`claude -p model server on ${server.baseUrl} (model ids: claude-haiku, claude-sonnet, claude-opus). Ctrl-C to stop.`);
		process.on("SIGINT", () => void server.close().then(() => process.exit(0)));
		return;
	}

	if (cmd === "list" || cmd === "killall" || cmd === "kill") {
		// Every pine daemon on this computer, whatever started it, found in the system's list of processes.
		const { findDaemons, stopDaemons } = await import("./daemons.ts");
		const only = typeof flags.home === "string" ? home : undefined;
		// pine kill <pid> stops a daemon pine found, never whatever process a number names.
		const pid = cmd === "kill" ? Number(rest[0]) : undefined;
		if (cmd === "kill" && !(Number.isInteger(pid) && pid! > 0)) throw new Error("usage: pine kill <pid>   (pine list shows the numbers)");
		// macOS and Windows ignore case in a path, so --home does too there.
		const same = (a: string, b: string) => (process.platform === "darwin" || process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
		const daemons = (await findDaemons(COMMANDS)).filter((d) => (!only || same(d.home, only)) && (pid === undefined || d.pid === pid));
		const tilde = (p: string) => (p === os.homedir() || p.startsWith(`${os.homedir()}${path.sep}`) ? `~${p.slice(os.homedir().length)}` : p);
		const line = (d: (typeof daemons)[number]) =>
			`${d.pid}  ${d.command}${d.app ? " (the Pine app)" : ""}  home ${tilde(d.home)}  ${d.base ?? (d.portsKnown ? "control API not answering" : "control API not known")}  up ${since(d.age)}`;
		const none = only ? `No pine daemon runs for ${tilde(only)}.` : "No pine daemon runs on this computer.";
		if (cmd === "list") {
			if (flags.json === true) return out(daemons);
			if (!daemons.length) return out(none);
			for (const d of daemons) out(line(d));
			return;
		}
		if (!daemons.length) {
			if (cmd === "kill") throw new Error(`${pid} is not a pine daemon${only ? ` of ${tilde(only)}` : ""}, so it is left alone. pine list shows the ones there are.`);
			return out(none);
		}
		let failed = false;
		for (const r of await stopDaemons(daemons)) {
			if (r.how === "failed") failed = true;
			out(`${r.how === "stopped" ? "Stopped" : r.how === "killed" ? "Killed (it did not stop within 12 seconds)" : `Could not stop (${r.error})`}  ${line(r.daemon)}`);
		}
		if (failed) process.exitCode = 1;
		return;
	}

	if (cmd === "service") {
		// The answer is for a program: one line of JSON on stdout, whatever happens, and nothing else there.
		const say = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
		let service: Awaited<ReturnType<typeof ensureDaemon>>;
		try {
			if (!fs.existsSync(path.join(home, "pine.json"))) throw new Error(`there is no pine home at ${home} yet. Create one with: pine init${home === defaultHome() ? "" : ` ${home}`}`);
			const cfg = loadConfig(home);
			service = await ensureDaemon(cfg);
			// The version of the daemon handed on, which is this pine's only when it started it here.
			say({ base: service.base, token: service.token, mode: service.mode, started: service.started, home: cfg.home, version: service.version });
		} catch (e) {
			say({ error: e instanceof Error ? e.message : String(e) });
			process.exit(1);
		}
		// A daemon that runs already goes on without this command.
		if (!service.started) process.exit(0);
		reportDaemonErrors();
		const stop = stopOnSignal(() => service.stop());
		// The program that started this holds its input open for as long as it lives. When that
		// closes, the program is gone, however it went, and its daemon is not left behind. A
		// terminal's input is a person's: there Ctrl-C ends it.
		if (flags.keep !== true && flags["detach-stdin"] !== true && !process.stdin.isTTY) {
			process.stdin.on("end", stop);
			process.stdin.on("close", stop);
			process.stdin.on("error", stop);
			process.stdin.resume();
		}
		return;
	}

	if (cmd === "catalog" && rest[0] === "validate") {
		return catalogValidateCommand(rest[1], flags.json === true, out);
	}

	if ((!cmd || cmd === "tui") && !fs.existsSync(path.join(home, "pine.json"))) return out(`No pine home at ${home} yet. Create one with:\n\n  pine init\n\n${HELP}`);
	const cfg = loadConfig(home);

	if (!cmd || cmd === "tui") {
		const { runTui } = await import("./tui/run.ts");
		if (flags.worktree !== undefined && flags.worktree !== false && !folder) throw new Error("--worktree goes with a folder: pine <folder> --worktree [name]");
		return runTui(cfg, { folder, worktree: typeof flags.worktree === "string" ? flags.worktree : flags.worktree === true ? true : undefined });
	}

	if ((cmd === "login" || cmd === "logout") && (rest[0] === "brave" || rest[0] === "keenable" || rest[0] === "typesafe")) {
		const { readSecret } = await import("./login.ts");
		const daemon = async (pathname: string, body: unknown) => {
			try {
				const api = client(cfg);
				if (!(await reachable(`${api.base}/health`))) return false;
				await api.post(pathname, body);
				return true;
			} catch (e) {
				if (e instanceof Error && !/fetch failed|ECONNREFUSED|aborted|timeout/i.test(e.message)) throw e;
				return false;
			}
		};
		if (rest[0] === "typesafe") {
			const { signInTypesafe, signOutTypesafe, TYPESAFE } = await import("./decisions.ts");
			if (cmd === "login") {
				const key = (await readSecret(`TypeSafe API key (from ${TYPESAFE.console})`)).trim();
				if (!(await daemon("/decisions/typesafe", { key }))) await signInTypesafe(cfg, key);
				out("Signed in to TypeSafe. Add Jev as a decision model in Settings > Models, or ask the main agent.");
			} else {
				if (!(await daemon("/decisions/typesafe/remove", {}))) signOutTypesafe(cfg);
				out("Signed out of TypeSafe.");
			}
			return;
		}
		const { SEARCH, signInSearch, signOutSearch } = await import("./search.ts");
		const engine = rest[0];
		const s = SEARCH[engine];
		if (cmd === "login") {
			const key = (await readSecret(`${s.name} API key (from ${s.console})`)).trim();
			if (!(await daemon("/search/key", { engine, key }))) await signInSearch(cfg, engine, key);
			out(`Web search can use ${s.name} now, for all agents.`);
		} else {
			if (!(await daemon("/search/key/remove", { engine }))) signOutSearch(cfg, engine);
			out(`pine's ${s.name} key is gone; web search goes on without it.`);
		}
		return;
	}

	if (cmd === "login" || cmd === "logout") {
		const { login, logout } = await import("./login.ts");
		if (!rest[0]) throw new Error(`usage: pine ${cmd} <provider>   (for example opencode-go, opencode, anthropic, openai-codex)`);
		if (cmd === "login") {
			await login(cfg, rest[0], flags["api-key"] === true ? "api_key" : flags.oauth === true ? "oauth" : undefined);
			// A running daemon reads the sign-in at once, and runs on its models if the model before could not answer.
			const told = await (async () => {
				try {
					const api = client(cfg);
					if (!(await reachable(`${api.base}/health`))) return undefined;
					return (await api.post("/models/refresh", { provider: rest[0] })) as { chosen?: string };
				} catch {
					return undefined;
				}
			})();
			if (told?.chosen) out(`Your agents run on ${told.chosen} now: the model before could not answer.`);
			else if (!told) out("If your agents' model cannot answer, pine chooses one of these the next time it starts.");
		} else {
			await logout(cfg, rest[0]);
			try {
				const api = client(cfg);
				if (await reachable(`${api.base}/health`)) await api.post("/models/refresh");
			} catch {}
		}
		return;
	}

	if (cmd === "acp") return acpCommand(cfg, rest, flags, out);
	if (cmd === "mcp") return mcpCommand(cfg, process.argv.slice(process.argv.indexOf("mcp") + 1), out);
	if (cmd === "agent") return agentCommand(cfg, process.argv.slice(process.argv.indexOf("agent") + 1), out);
	if (cmd === "catalog") return catalogCommand(cfg, process.argv.slice(process.argv.indexOf("catalog") + 1), out);

	if (cmd === "model") {
		const { addModelServer, checkServerName, listModelServers, lookAt, modelKeyName, removeModelServer, serverUrl, setDefaultLimits } = await import("./models.ts");
		const sub = rest.shift() ?? "list";
		const sized = (m: { contextWindow?: number; images: boolean; video?: boolean; reasoning: boolean }) => `${m.contextWindow ? `${m.contextWindow} tokens of context` : "context not given"}, ${m.images && m.video ? "text, pictures and video" : m.images ? "text and pictures" : m.video ? "text and video" : "text"}${m.reasoning ? ", thinks" : ""}`;
		// A running daemon reads the file again at once; without one it is read at the next start.
		const refreshed = async (): Promise<boolean> => {
			try {
				const api = client(cfg);
				if (!(await reachable(`${api.base}/health`, 5000))) return false;
				await api.post("/models/refresh");
				return true;
			} catch {
				return false;
			}
		};
		if (sub === "list") {
			const showAll = flags.all === true;
			const hidden = new Set(cfg.providers.hidden);
			const allServers = listModelServers(cfg.home);
			const servers = showAll ? allServers : allServers.filter((s) => !hidden.has(s.name));
			if (!servers.length) {
				if (allServers.length && !showAll) {
					return out(`all model servers are hidden (${cfg.providers.hidden.join(", ")}). Pass --all to show them.`);
				}
				const extra = !showAll && cfg.providers.hidden.length ? `\nhidden providers: ${cfg.providers.hidden.join(", ")} (pass --all or update providers.hidden in pine.json)` : "";
				return out(`no model servers of your own. Add one with: pine model add <name> <address>   (for example: pine model add studio http://127.0.0.1:8080)${extra}`);
			}
			for (const s of servers) {
				out(`${s.name}${hidden.has(s.name) ? " (hidden)" : ""}  ${s.baseUrl}  key: ${s.key}`);
				for (const m of s.models) {
					const ref = `${s.name}/${m.id}`;
					if (!showAll && cfg.providers.hiddenModels.includes(ref)) continue;
					out(`    ${ref}${cfg.providers.hiddenModels.includes(ref) ? " (hidden)" : ""}  ${sized(m)}`);
				}
			}
			if (!showAll && cfg.providers.hidden.length) out(`hidden providers: ${cfg.providers.hidden.join(", ")} (pass --all to include hidden servers)`);
			if (!showAll && cfg.providers.hiddenModels.length) out(`hidden models: ${cfg.providers.hiddenModels.join(", ")} (pass --all to include hidden models)`);
			return;
		}
		if (sub === "add") {
			const [name, address] = rest;
			if (!name || !address) throw new Error("usage: pine model add <name> <address> [--context tokens] [--images | --no-images] [--reasoning | --no-reasoning]\n       for example: pine model add studio http://127.0.0.1:8080");
			const baseUrl = serverUrl(address);
			const { knownProviders, readSecret } = await import("./login.ts");
			checkServerName(name, await knownProviders(cfg));
			let look = await lookAt(baseUrl);
			let key: string | undefined;
			if (look.locked) {
				key = await readSecret(`${new URL(baseUrl).host} wants a key. API key`);
				process.stdin.pause();
				if (!key) throw new Error("no key given; nothing was added");
				look = await lookAt(baseUrl, key);
				if (look.locked) throw new Error("the server did not accept that key; nothing was added");
			}
			const context = flags.context === undefined ? undefined : Number(flags.context);
			const models = addModelServer(cfg.home, { name, baseUrl, key, models: look.models, context, images: typeof flags.images === "boolean" ? flags.images : undefined, reasoning: typeof flags.reasoning === "boolean" ? flags.reasoning : undefined });
			if (look.ping) setDefaultLimits(cfg, models, 1);
			const live = await refreshed();
			out(`Added "${name}" at ${baseUrl}`);
			for (const m of listModelServers(cfg.home).find((s) => s.name === name)?.models ?? []) out(`    ${name}/${m.id}  ${sized(m)}`);
			if (key) out(`The server's key is in ${path.join(cfg.home, ".env")} as ${modelKeyName(name)}.`);
			return out(`${live ? "The running pine has it now." : "pine has it when it next starts."} Choose a model with /model ${models[0]} in the terminal UI.`);
		}
		if (sub === "remove") {
			if (!rest[0]) throw new Error("usage: pine model remove <name>");
			if (!removeModelServer(cfg, rest[0])) throw new Error(`no model server "${rest[0]}". pine model list shows what there is.`);
			await refreshed();
			return out(`Removed "${rest[0]}".`);
		}
		throw new Error(`unknown: pine model ${sub}. Use add, list or remove.`);
	}

	if (cmd === "schedules") {
		await readReminders(cfg);
		const list = [...cfg.schedules.map((s) => ({ s, whom: s.task ? "all agents" : `event ${s.topic} only`, paused: false })), ...Object.values(cfg.agents).flatMap((a) => a.schedules.map((s) => ({ s, whom: s.session ? `conversation ${s.session} of ${a.id}` : `agent ${a.id}`, paused: a.subscriptionsPaused })))];
		if (!list.length) return out("nothing is scheduled. An agent schedules something when you ask it to (\"every morning at seven ...\", \"remind me at five\"), or write it under \"schedules\"; see docs/references/events.md");
		for (const { s, whom, paused } of list) {
			out(`${s.name}  ${whom}  ${whenText(s)}${paused ? "  [paused]" : ""}`);
			if (s.task) out(`    ${s.task}`);
		}
		return;
	}

	if (cmd === "skills") {
		const list = await allSkillsWithExtensions(cfg);
		const unread = allUnreadSkills(cfg);
		const cannot = () => {
			if (!unread.length) return;
			out(`\nNot loaded (${unread.length}):`);
			for (const s of unread) out(`  ! ${s.file}${s.agent ? `  (agent ${s.agent})` : ""}\n    ${s.why}`);
		};
		if (!list.length && unread.length) return cannot();
		if (!list.length) return out("no skills yet. An agent writes one when you ask it to (\"make a skill for this\"), or put a folder with a SKILL.md into the skills folder of pine's home or of an agent; see docs/references/agents.md");
		for (const s of list) {
			const whom = s.scope === "global" ? (s.agents ? `agents ${s.agents.join(", ")}` : "all agents") : s.scope === "agent" ? `agent ${s.agent}` : `conversation ${s.session} of ${s.agent}`;
			const origin = s.managed ? "" : s.own ? "  [in a skill folder of the agent, which it edits itself]" : s.fromExtension ? `  [from extension ${s.fromExtension}]` : s.standard ? "  [from ~/.agents/skills]" : "  [yours, from the configuration]";
			out(`${s.name}  ${whom}${origin}`);
			out(`    ${s.description}`);
			out(`    ${s.dir}`);
		}
		cannot();
		return;
	}

	if (cmd === "extensions") {
		const { listExtensions } = await import("./extensions.ts");
		const list = await listExtensions(cfg);
		if (!list.length) return out("no extensions. Install one in the Pine app (Settings > Extensions) or ask the main agent (\"install the extension npm:name\"); see docs/references/extensions.md");
		for (const x of list) {
			out(`${x.name}${x.version ? ` ${x.version}` : ""}  ${x.scope === "global" ? "all agents" : `agent ${x.agent}`}${x.managed ? "" : "  [yours, put there by hand]"}${x.problem ? `  [${x.problem}]` : ""}`);
			if (x.description) out(`    ${x.description}`);
			out(`    ${x.source}`);
		}
		return;
	}

	if (cmd === "chrome") {
		const { chromeState, connectChrome, disconnectChrome } = await import("./chrome.ts");
		if (rest[0] !== undefined && rest[0] !== "install" && rest[0] !== "remove") throw new Error("usage: pine chrome [install | remove]");
		if (rest[0] === "remove") return disconnectChrome(cfg), out("pine is no longer connected to your browsers. The extension itself you remove in the browser (chrome://extensions).");
		if (rest[0] === "install") connectChrome(cfg);
		const state = chromeState(cfg);
		if (!state.set) return out("Your own browser is not connected to pine. Connect it with: pine chrome install\nThen agents can work in Chrome, Brave or Edge, in a tab group of their own, with your logins; see docs/references/mcp.md, \"Your own browser\"");
		const known = state.browsers.filter((b) => b.registered).map((b) => b.name);
		out(known.length ? `pine is connected to: ${known.join(", ")}` : "pine found no browser of Chrome's kind on this account (Chrome, Brave, Edge, Chromium, Vivaldi, Arc).");
		if (state.connected) return out(`The extension is running in ${state.connected.browser}${state.connected.version ? ` ${state.connected.version}` : ""}. Tell an agent to use your browser, or set it for all conversations: Settings > General > Browser in the Pine app (the setting defaults.browser).`);
		out("The extension does not answer yet. It needs:");
		out(state.store ? `  1. the extension, from ${state.store}` : `  1. the extension: open chrome://extensions in the browser, switch on "Developer mode", press "Load unpacked" and pick\n     ${state.folder}`);
		out("  2. the browser restarted once, if it ran before pine was connected");
		return;
	}

	if (cmd === "check") {
		out(`home       ${cfg.home}`);
		out(`http       ${cfg.http ? `${cfg.http.host}:${cfg.http.port}, hooks: ${Object.keys(cfg.http.hooks).join(", ") || "none"}` : "off"}`);
		out(`global mcp ${Object.keys(cfg.mcp).join(", ") || "none"}`);
		out(`routes     ${cfg.routes.length}, schedules ${cfg.schedules.length}`);
		{
			const { cannotRun, readAcp } = await import("./acp.ts");
			const acp = Object.entries(readAcp(cfg.home, (p) => out(`  ! ${p}`)).harnesses);
			if (acp.length) out(`acp        ${acp.map(([id, e]) => `${id} (${e.name}${e.version ? ` ${e.version}` : ""})`).join(", ")}${cannotRun() ? `; cannot run here: ${cannotRun()}` : ""}`);
		}
		const { browserReady } = await import("./browser-build.ts");
		if ((await browserReady()) === false) out("browser    not on this computer in the build this pine drives: the browser tools do not work until you run: pine browser-install");
		for (const a of Object.values(cfg.agents)) {
			out(`\nagent ${a.id}${a.id === mainAgentId(cfg) ? " (main)" : ""}: ${purposeOf(a) || "no purpose given"}`);
			out(`  workspace  ${a.workspace}`);
			out(`  model      ${a.model ?? cfg.defaults.model ?? "none yet"}`);
			out(`  tools      ${(a.tools ?? ["read", "bash", "edit", "write"]).join(", ")}`);
			out(`  mcp        ${Object.keys(effectiveMcp(cfg, a)).join(", ") || "none"}`);
			// App control is given by where pine runs and how far the agent reaches, not by the list above alone.
			if (Object.values(effectiveMcp(cfg, a)).some((s) => s.pine === "computer")) {
				out(`  apps       ${!(await import("./computer.ts")).hasDesktop() ? (process.platform === "linux" ? "not here: app control works on Linux with an X11 desktop (DISPLAY set, not Wayland)" : "not on this system: app control works on macOS, Windows and Linux with X11") : !unsandboxed(levelOf(a)) ? "no: app control is for an agent in auto or bypass mode, which works with your whole account" : `it can operate the apps on this ${process.platform === "darwin" ? "Mac" : "computer"} in your own conversations; you are asked once per app`}`);
			}
			out(`  skills     ${(await listAllSkills(cfg, a, "main")).map((s) => s.name).join(", ") || "none"}`);
			out(`  delegates  ${delegatesText(cfg, a)}; sub-agents ${a.subagents.enabled ? `up to ${a.subagents.maxParallel}` : "off"}`);
			out(`  mode       ${a.mode}`);
			// What that means for this agent, so that nobody has to read code to know.
			const open = unsandboxed(levelOf(a));
			const reach = open ? "your whole account and the network" : `the agent's own folder${a.sandbox.network ? " and the network" : ""}`;
			out(`  reaches    ${reach}`);
			out(`  sandbox    ${open ? `off in ${levelOf(a)} mode; on for runs that events from outside start` : `on, network ${a.sandbox.network ? "allowed" : "blocked"}`}; untrusted events: ${a.untrusted === false ? "refused" : a.untrusted.tools.join(", ") || "no tools"}`);
		}
		const keys = modelKeys(cfg.home).problems;
		if (keys.length) out(`\nModel notes:\n${keys.map((k) => `  ! ${k}`).join("\n")}`);
		const unread = allUnreadSkills(cfg);
		if (unread.length) out(`\nSkill files that are not loaded:\n${unread.map((s) => `  ! ${s.file}: ${s.why}`).join("\n")}`);
		const warnings = audit(cfg);
		out(warnings.length ? `\nSecurity notes:\n${warnings.map((w) => `  ! ${w}`).join("\n")}` : "\nNo security notes.");
		// Which conversations hold a worktree is the daemon's to say; without one running, check says nothing about them.
		const trees: Array<{ agent?: string; session?: string; path: string; branch?: string; orphan?: boolean }> | undefined = cfg.http ? await client(cfg).get("/worktrees").catch(() => undefined) : undefined;
		if (trees?.length) {
			out("\nWorktrees:");
			for (const t of trees) out(`  ${t.branch ?? "(no branch)"}  ${t.path}\n    ${t.orphan ? `no conversation works here any more. pine removes it once its work is merged: pine storage fold "${t.path}" (keep the work on its branch) or pine storage discard "${t.path}"` : `conversation ${t.session} of ${t.agent}`}`);
		}
		return;
	}

	if (cmd === "start") {
		const { startPine } = await import("./pine.ts");
		reportDaemonErrors();
		const pine = await startPine({ config: cfg });
		stopOnSignal(() => pine.stop(), true);
		return;
	}

	if (cmd === "run") {
		const { runHeadless } = await import("./headless.ts");
		let prompt = "";
		if (typeof flags["task-file"] === "string") {
			prompt = fs.readFileSync(expandHome(flags["task-file"]), "utf8");
		} else {
			const cleanPos = rest[0] === "--" ? rest.slice(1) : rest;
			if (cleanPos.length) {
				prompt = cleanPos.join(" ");
			} else if (!process.stdin.isTTY) {
				const chunks: Buffer[] = [];
				for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
				prompt = Buffer.concat(chunks).toString("utf8");
			}
		}
		if (!prompt.trim()) {
			throw new Error("usage: pine run [task...] [--task-file <file>] [--agent id] [--cwd dir] [--model provider/model] [--thinking level] [--mode auto|safe|bypass] [--trajectory <file>] [--json]");
		}
		const ac = new AbortController();
		let sigCode: number | undefined;
		const onSig = (code: number) => () => {
			sigCode = code;
			ac.abort();
		};
		const onTerm = onSig(143);
		const onInt = onSig(130);
		process.on("SIGTERM", onTerm);
		process.on("SIGINT", onInt);
		try {
			const res = await runHeadless({
				config: cfg,
				prompt,
				agent: typeof flags.agent === "string" ? flags.agent : undefined,
				session: typeof flags.session === "string" ? flags.session : undefined,
				cwd: typeof flags.cwd === "string" ? expandHome(flags.cwd) : process.cwd(),
				model: typeof flags.model === "string" ? flags.model : undefined,
				thinking: typeof flags.thinking === "string" ? flags.thinking : typeof flags.effort === "string" ? flags.effort : undefined,
				mode: typeof flags.mode === "string" ? (flags.mode as any) : undefined,
				trajectory: typeof flags.trajectory === "string" ? expandHome(flags.trajectory) : undefined,
				signal: ac.signal,
			});
			if (flags.json) out(res);
			else if (res.text) out(res.text);
			if (res.error && !flags.json) report(`pine run: ${res.error}`);
			process.exit(sigCode ?? res.exitCode);
		} finally {
			process.off("SIGTERM", onTerm);
			process.off("SIGINT", onInt);
		}
	}

	const api = client(cfg);
	const qs = (o: Record<string, unknown>) => {
		const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== true && v !== false);
		return p.length ? `?${p.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&")}` : "";
	};
	switch (cmd) {
		case "status":
			return out(await api.get("/status"));
		case "agents":
			return out(await api.get("/agents"));
		case "send": {
			const agent = rest.shift();
			if (!agent || !rest.length) throw new Error("usage: pine send <agent> <text...>");
			const r = await api.post(`/agents/${agent}/prompt`, { prompt: rest.join(" "), session: flags.session, wait: flags.wait !== false });
			if (flags.wait === false) return out(`task #${r.task} queued`);
			if (r.status !== "done") throw new Error(`task #${r.id} ${r.status}: ${r.error ?? ""}`);
			return out(r.text);
		}
		case "emit": {
			if (!rest[0]) throw new Error("usage: pine emit <topic> [json]");
			const r = await api.post("/events", { topic: rest[0], payload: rest[1] !== undefined ? JSON.parse(rest[1]) : null });
			return out(`event #${r.id}`);
		}
		case "events": {
			const events: any[] = await api.get(`/events${qs({ topic: flags.topic, limit: flags.limit ?? 30 })}`);
			for (const e of events) out(line(e));
			if (!flags.follow) return;
			const res = await fetch(`${api.base}/events/stream${qs({ topic: flags.topic })}`, { headers: { authorization: `Bearer ${api.token}` } });
			for await (const event of readEvents(res)) {
				out(line(event));
				if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
			}
			return;
		}
		case "tasks": {
			const tasks: any[] = await api.get(`/tasks${qs({ agent: flags.agent, status: flags.status, limit: flags.limit ?? 20 })}`);
			for (const t of tasks.reverse()) out(`#${String(t.id).padEnd(5)} ${when(t.created)}  ${t.status.padEnd(9)} ${`${t.agent}/${t.session}`.padEnd(26)} ${t.kind.padEnd(9)} ${String(t.meta?.label ?? t.prompt).replace(/\s+/g, " ").slice(0, 90)}`);
			return;
		}
		case "task":
			return out(await api.get(`/tasks/${rest[0]}`));
		case "cancel":
			return out(await api.post(`/tasks/${rest[0]}/cancel`));
		case "state":
			for (const s of (await api.get(`/state${qs({ key: rest[0] })}`)) as any[]) out(`${s.key} = ${JSON.stringify(s.value)}   (${when(s.ts)}, ${s.source})`);
			return;
		case "source": {
			const [sub, name, trust] = rest;
			if (sub !== "trust" || !name || (trust !== "owner" && trust !== "untrusted")) throw new Error("usage: pine source trust <name> <owner|untrusted> [--agent id]");
			const agent = typeof flags.agent === "string" ? flags.agent : undefined;
			const r = (await api.post("/sources/trust", { name, trust, ...(agent ? { agent } : {}) })) as { name: string; scope: string; trust: string };
			return out(`Updated source "${r.name}" (${r.scope}) trust to ${r.trust}.`);
		}
		case "sources": {
			const list: any[] = await api.get("/sources");
			if (!list.length) return out(`no event sources configured (add "sources" to pine.json or an agent.json; see docs/references/sources.md)`);
			for (const s of list) {
				out(`${s.name}${s.scope === "global" ? "" : ` (of ${s.scope})`}  ${s.type}  ${s.error ? `not running: ${s.error}` : s.running ? "running" : "idle, nobody is subscribed"}${s.trust === "owner" ? "  [yours]" : ""}`);
				if (s.description) out(`    ${s.description}`);
				if (s.status) out(`    ${s.status}`);
				out(`    subscribers: ${s.subscribers.join(", ") || "none"} · ${s.last ? `last event ${when(s.last.ts)} (${s.last.topic}), ${s.events} since start` : "no events since start"}`);
			}
			return;
		}
		case "subscribe":
		case "unsubscribe": {
			const details = { note: flags.note, throttle: flags.throttle, debounce: flags.debounce, separate: flags.separate === true, when: typeof flags.when === "string" ? JSON.parse(flags.when) : undefined };
			if (flags.global === true) {
				if (!rest[0]) throw new Error(`usage: pine ${cmd} --global <source>`);
				if (cmd === "unsubscribe") return out(((await api.post("/unsubscribe", { source: rest[0] })) as any).unsubscribed ? `all agents: no longer subscribed to ${rest[0]}` : `there was no subscription of all agents to ${rest[0]}`);
				const all: any = await api.post("/subscribe", { source: rest[0], ...details });
				return out(`all agents are subscribed to ${rest[0]} (${all.running ? "running" : "not running"}); it wakes ${all.agents.join(", ") || "nobody yet"}, each in their main conversation`);
			}
			if (!rest[0] || !rest[1]) throw new Error(`usage: pine ${cmd} <agent> <source>${cmd === "subscribe" ? " [--session name] [--note text] [--throttle 5m | --debounce 5s] [--when json]" : " [--session name]"}\n       pine ${cmd} --global <source>`);
			if (cmd === "unsubscribe") {
				const r: any = await api.post(`/agents/${rest[0]}/unsubscribe`, { source: rest[1], session: typeof flags.session === "string" ? flags.session : undefined });
				return out(r.unsubscribed ? `${rest[0]} is no longer subscribed to ${rest[1]}${r.sessions.some((x: string) => x !== "main") ? ` (conversations: ${r.sessions.join(", ")})` : ""}` : `${rest[0]} was not subscribed to ${rest[1]}`);
			}
			// --fresh: a conversation of its own for every event, instead of the agent's main one.
			const info: any = await api.post(`/agents/${rest[0]}/subscribe`, { source: rest[1], session: flags.fresh === true ? "new" : flags.session, ...details });
			return out(`${rest[0]} is subscribed to ${rest[1]} (${info.running ? "running" : "not running"}); each event wakes it in ${info.session === "new" ? "a fresh conversation" : `the conversation "${info.session}"`}`);
		}
		case "approvals": {
			const list: any[] = await api.get("/approvals");
			if (!list.length) return out("nothing waits for approval");
			for (const a of list) out(`${a.id}  ${a.agent} (task #${a.task}) wants ${a.summary.split("\n")[0]}\n      why: ${a.why}${a.expires ? `\n      expires ${when(a.expires)}` : ""}`);
			return;
		}
		case "approve":
		case "deny":
			return out(await api.post(`/approvals/${rest[0]}`, { allow: cmd === "approve", always: flags.always === true, persist: flags.persist === true }));
		case "permissions": {
			const sub = rest[0];
			const scope = typeof flags.agent === "string" && flags.agent.trim() ? flags.agent.trim() : "global";
			if (!sub) {
				const list = (await api.get("/permissions")) as { global: Array<{ action: string; target: string; effect: string }>; agents: Record<string, Array<{ action: string; target: string; effect: string }>> };
				const show = (title: string, rules: Array<{ action: string; target: string; effect: string }>) => {
					out(`${title}:`);
					if (!rules.length) return out("  (none)");
					rules.forEach((r, i) => out(`  ${i}: ${r.effect.padEnd(5)} ${r.action}  ${r.target}`));
				};
				if (scope !== "global") show(`Agent ${scope}`, list.agents[scope] ?? []);
				else {
					show("Global", list.global);
					for (const [id, rules] of Object.entries(list.agents)) if (rules.length) show(`Agent ${id}`, rules);
				}
				return;
			}
			if (sub === "allow" || sub === "ask" || sub === "deny") {
				const action = rest[1];
				const target = rest.slice(2).join(" ");
				if (!action || !target) throw new Error("usage: pine permissions allow|ask|deny <action> <target> [--agent <id>]");
				const next = await api.post("/permissions", { scope, add: { action, target, effect: sub } });
				return out(next);
			}
			if (sub === "remove" || sub === "rm") {
				const idx = Number(rest[1]);
				if (!Number.isInteger(idx) || idx < 0) throw new Error("usage: pine permissions remove <index> [--agent <id>]");
				const next = await api.post("/permissions", { scope, remove: idx });
				return out(next);
			}
			throw new Error("usage: pine permissions [allow|ask|deny <action> <target> | remove <index>] [--agent <id>]");
		}
		case "mode": {
			if (!rest[0]) throw new Error("usage: pine mode <agent> [auto|safe|manual|bypass|plan]");
			if (rest[1]) return out(await api.post(`/agents/${rest[0]}/mode`, { mode: rest[1] }));
			const agent = ((await api.get("/agents")) as any[]).find((a) => a.id === rest[0]);
			if (!agent) throw new Error(`unknown agent "${rest[0]}"`);
			return out(agent.mode);
		}
		case "storage": {
			const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
			const sub = rest[0];
			if (sub === "tidy") {
				const t = (await api.post("/storage/tidy", {})) as Record<string, number | boolean>;
				const num = (k: string) => Number(t[k] ?? 0);
				const extra = [
					num("sources") && `${num("sources")} received files`,
					num("events") && `${num("events")} old events`,
					num("media") && `${num("media")} tool pictures`,
					num("thumbs") && `${num("thumbs")} cached thumbnails`,
					t.logRolled && "log rolled",
				].filter(Boolean);
				return out(`Tidied: ${num("conversations")} conversations, what ${num("runs")} sub-agent runs did, ${num("scratch")} temp files, ${mb(num("caches"))} of caches, ${num("folders")} files in swept workspace folders, ${num("trash")} trashed items, ${num("designs")} design workspaces, ${num("worktrees")} worktrees${extra.length ? `, ${extra.join(", ")}` : ""}.`);
			}
			if (sub === "clear") {
				const what = rest[2] === "temp" ? "scratch" : rest[2];
				if (!rest[1] || !["caches", "scratch", "trash", "designs"].includes(String(what))) throw new Error("usage: pine storage clear <agent> caches|temp|trash|designs");
				const r = (await api.post("/storage/clear", { agent: rest[1], what })) as { freed: number };
				return out(`Cleared ${mb(r.freed)}.`);
			}
			if (sub === "fold" || sub === "discard") {
				if (!rest[1]) throw new Error(`usage: pine storage ${sub} <the worktree's folder>`);
				const r = (await api.post("/worktrees/remove", { path: path.resolve(expandHome(rest[1])), how: sub })) as { branch?: string };
				return out(sub === "fold" ? `Folded: the folder is gone${r.branch ? `, and its work is on the branch ${r.branch}` : "; it held nothing"}.` : "Discarded: the folder and its branch are gone.");
			}
			if (sub === "review") {
				const r = (await api.post("/storage/review", {})) as { started: boolean; task?: number };
				return out(r.started ? `The main agent goes through the agents' workspaces with them (task #${r.task}; pine task ${r.task} shows what it did).` : "Nothing to go through: no workspace holds a file old enough to be tidied.");
			}
			if (sub) throw new Error("usage: pine storage [tidy | review | clear <agent> caches|temp|trash|designs | fold <folder> | discard <folder>]");
			const st = (await api.get("/storage")) as import("./agents.ts").Storage;
			out(`pine's home holds ${mb(st.total)}.`);
			out(`  pine itself  database ${mb(st.pine.database)} · log ${mb(st.pine.log)} · tool pictures ${mb(st.pine.media)} · image thumbnails ${mb(st.pine.thumbs)} · folder states for undo ${mb(st.pine.snapshots)} · files sources received ${mb(st.pine.sources)} · peers ${mb(st.pine.peers)}`);
			for (const a of st.agents) {
				const c = a.cleanup;
				const own = (k: string) => (a.own.includes(k) ? "*" : "");
				const after = (n: number, k: string) => (n > 0 ? `after ${n}${own(k)} days` : `never${own(k)}`);
				const trash = c.trashDays > 0 ? `after ${c.trashDays}${own("trashDays")} days` : `at once${own("trashDays")}`;
				const idle = c.idleDays > 0 ? `nothing used for ${c.idleDays}${own("idleDays")} days` : `with no wait${own("idleDays")}`;
				out(`  ${a.id}  ${mb(a.conversations + a.runs + a.workspace + a.designs + a.trash + a.scratch + a.caches + a.home)}\n    conversations ${mb(a.conversations)} · sub-agent runs ${mb(a.runs)} · workspace ${mb(a.workspace)} · designs ${mb(a.designs)} · trash ${mb(a.trash)} · temp ${mb(a.scratch)} · caches ${mb(a.caches)} · rest of its home ${mb(a.home)}`);
				out(`    removed by itself: conversations ${after(c.conversationDays, "conversationDays")} · archived ${after(c.archiveDays, "archiveDays")} · ephemeral sessions ${after(c.ephemeralDays, "ephemeralDays")} · runs ${after(c.runDays, "runDays")} · temp ${after(c.scratchDays, "scratchDays")} · caches ${c.cacheMb > 0 ? `above ${c.cacheMb}${own("cacheMb")} MB` : `no cap${own("cacheMb")}`} · trash ${trash} · designs ${after(c.designDays, "designDays")}${Object.keys(c.folders).length ? ` · folders: ${Object.entries(c.folders).map(([f, d]) => `${f} (${d}d)`).join(", ")}` : ""} · received files ${after(c.receivedDays, "receivedDays")}${c.protect.length ? ` · protected: ${c.protect.join(", ")}` : ""}`);
				out(`    its workspace is tidied: ${c.tidy === "off" ? "never (off)" : c.tidy === "ask" ? "with your yes to each list" : `without a question, what it released and ${idle}`}${own("tidy")}`);
			}
			if (st.agents.some((a) => a.own.length)) out("  (* the agent's own setting)");
			if (st.orphans.length) {
				out("\nWorktrees no conversation works in any more:");
				for (const o of st.orphans) out(`  ${o.branch}  ${mb(o.bytes)}  ${o.path}\n    pine storage fold "${o.path}" (commit what is open on its branch, remove the folder) or pine storage discard "${o.path}"`);
			}
			return;
		}
		case "peer": {
			const sub = rest[0] ?? "list";
			const parseAgents = (v: unknown) =>
				typeof v === "string"
					? v.trim() === "" || v.trim() === "none"
						? []
						: v.split(",").map((s) => s.trim()).filter(Boolean)
					: undefined;
			const commonOpts = () => {
				if (flags.access !== undefined && flags.access !== "full" && flags.access !== "models") throw new Error("--access is full or models");
				if (flags.auto && flags.ask) throw new Error("give --auto or --ask, not both");
				if (flags.files && flags["no-files"]) throw new Error("give --files or --no-files, not both");
				return {
					...(typeof flags.access === "string" ? { access: flags.access } : {}),
					...(typeof flags.trust === "string" ? { trust: flags.trust } : {}),
					...(flags.agents !== undefined ? { agents: parseAgents(flags.agents) } : {}),
					...(flags.auto ? { approval: "auto" } : flags.ask ? { approval: "ask" } : {}),
					...(typeof flags.rate === "string" ? { rateLimit: Number(flags.rate) } : {}),
					...(flags.files ? { files: true } : flags["no-files"] ? { files: false } : {}),
				};
			};
			if (sub === "stdio") {
				const { default: WebSocket, createWebSocketStream } = await import("ws");
				const wsUrl = `${api.base.replace(/^http/, "ws")}/peers/stdio`;
				const ws = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${api.token}` } });
				await new Promise<void>((resolve, reject) => {
					ws.once("open", () => resolve());
					ws.once("error", reject);
				});
				const stream = createWebSocketStream(ws);
				process.stdin.pipe(stream);
				stream.pipe(process.stdout);
				await new Promise<void>((resolve) => {
					const done = () => {
						process.stdin.unpipe(stream);
						stream.unpipe(process.stdout);
						try {
							ws.close();
						} catch {}
						resolve();
					};
					ws.once("close", done);
					ws.once("error", done);
					process.stdin.once("end", () => stream.end());
				});
				return;
			}
			if (sub === "status") {
				const st = await api.get("/peers");
				return out(st);
			}
			if (sub === "list") {
				const st = (await api.get("/peers")) as any;
				if (flags.json) return out(st);
				out(`This Pine: ${st.shortId} (${st.enabled ? (st.hostOnline ? "P2P online" : "P2P connecting") : "P2P off"}${st.visible ? ", visible on LAN" : ""})`);
				if (!st.peers?.length) return out("No paired peers.");
				for (const p of st.peers) {
					const remote = p.remoteAgents?.length ? p.remoteAgents.map((a: any) => `${a.id}@${p.name}`).join(", ") : "none cached";
					const exposed = p.agents?.length ? p.agents.join(", ") : "none";
					const quota = p.rateLimit > 0 ? ` · quota ${p.usage}/${p.rateLimit}/h` : "";
					out(`  ${p.name}, called "${p.label ?? p.name}"${p.access === "models" ? ", models only" : ""} [${p.online ? "online" : "offline"}, ${p.transport}${p.sshHost ? ` ${p.sshHost}` : ""}]  trust ${p.trust} · approval ${p.approval}${quota} · files ${p.files ? "on" : "off"}\n    local exposed: ${exposed}\n    remote agents: ${remote}\n    models shared: ${p.models?.length ? `${p.models.join(", ")}${p.modelRate > 0 ? ` (${p.modelUsage}/${p.modelRate}/h)` : ""}` : "none"} · models from it: ${p.borrowed?.length ? p.borrowed.join(", ") : "none"}`);
				}
				return;
			}
			if (sub === "add") {
				const name = rest[1];
				const sshHost = typeof flags.ssh === "string" ? flags.ssh.trim() : "";
				if (!name || !sshHost) throw new Error("usage: pine peer add <name> --ssh <host> [--access full|models] [--trust owner|untrusted] [--agents a,b]");
				const r = (await api.post("/peers/add", { name, sshHost, ...commonOpts() })) as any;
				return out(`Paired peer "${r.peer.name}" via SSH (${r.peer.sshHost}), trust: ${r.peer.trust}, remote agents: ${r.peer.remoteAgents.map((a: any) => `${a.id}@${r.peer.name}`).join(", ") || "none"}.`);
			}
			if (sub === "invite") {
				const name = rest[1];
				if (!name) throw new Error("usage: pine peer invite <name> [--access full|models] [--trust untrusted|owner] [--agents a,b] [--auto|--ask] [--rate N] [--files]");
				const r = (await api.post("/peers/invite", { name, ...commonOpts() })) as any;
				out(`Single-use invite for "${r.invite.name}" (expires in 10 min, trust: ${r.invite.trust}, exposes: ${r.invite.agents.join(", ") || "none"}):`);
				return out(r.invite.link);
			}
			if (sub === "join") {
				const link = rest[1];
				if (!link) throw new Error("usage: pine peer join <link> [--name <name>] [--access full|models] [--trust untrusted|owner] [--agents a,b]");
				const r = (await api.post("/peers/join", { link, ...(typeof flags.name === "string" ? { name: flags.name } : {}), ...commonOpts() })) as any;
				return out(`Joined peer "${r.peer.name}" (trust: ${r.peer.trust}, local exposed: ${r.peer.agents.join(", ") || "none"}, remote agents: ${r.peer.remoteAgents.map((a: any) => `${a.id}@${r.peer.name}`).join(", ") || "none"}).`);
			}
			if (sub === "update") {
				const name = rest[1];
				const badSsh = flags.ssh !== undefined && (typeof flags.ssh !== "string" || !flags.ssh.trim());
				if (!name || badSsh) throw new Error("usage: pine peer update <name> [--rename <what to call it>] [--access full|models] [--ssh <host>] [--trust owner|untrusted] [--agents a,b] [--auto|--ask] [--rate N] [--files|--no-files] [--models '*'|provider/*|provider/model,...|none] [--model-rate N]");
				const r = (await api.post("/peers/update", {
					name,
					...(typeof flags.rename === "string" ? { rename: flags.rename } : {}),
					...(typeof flags.ssh === "string" ? { sshHost: flags.ssh.trim() } : {}),
					...(flags.models !== undefined ? { models: parseAgents(flags.models) ?? [] } : {}),
					...(typeof flags["model-rate"] === "string" ? { modelRate: Number(flags["model-rate"]) } : {}),
					...commonOpts(),
				})) as any;
				return out(`Updated peer "${r.peer.name}" (called "${r.peer.label}", access: ${r.peer.access}, trust: ${r.peer.trust}, approval: ${r.peer.approval}, rate: ${r.peer.rateLimit}/h, files: ${r.peer.files ? "on" : "off"}, exposes: ${r.peer.agents.join(", ") || "none"}, shares models: ${r.peer.models.join(", ") || "none"}${r.peer.sshHost ? `, ssh: ${r.peer.sshHost}` : ""}).`);
			}
			if (sub === "remove") {
				const name = rest[1];
				if (!name) throw new Error("usage: pine peer remove <name>");
				const r = (await api.post("/peers/remove", { name })) as any;
				return out(r.removed ? `Removed peer "${name}".` : `Peer "${name}" not found.`);
			}
			if (sub === "refresh") {
				const name = rest[1];
				if (!name) throw new Error("usage: pine peer refresh <name>");
				const r = (await api.post("/peers/refresh", { name })) as any;
				return out(`Remote agents on "${name}": ${(r.agents ?? []).map((a: any) => `${a.id}@${name}`).join(", ") || "none"}.`);
			}
			throw new Error("usage: pine peer [list | status | add | invite | join | update | remove | refresh | stdio]");
		}
		case "share": {
			const group = rest[0];
			if (group !== "a2a") {
				throw new Error("usage: pine share a2a <card|send|get|cancel> ...");
			}
			const sub = rest[1];
			const shareId = rest[2];
			if (!shareId) {
				throw new Error("usage: pine share a2a <card|send|get|cancel> <share-id> ...");
			}
			if (sub === "card") {
				const agent = typeof flags.agent === "string" && flags.agent.trim() ? flags.agent.trim() : undefined;
				const q = agent ? `?agent=${encodeURIComponent(agent)}` : "";
				const r = (await api.get(`/shares/remote/${encodeURIComponent(shareId)}/a2a/card${q}`)) as any;
				if (flags.json) return out(r);
				const cards = Array.isArray(r.cards) ? r.cards : r.card ? [r.card] : [];
				if (!cards.length) return out("No opt-in A2A agents in this shared room.");
				for (const c of cards) {
					const iface = c.supportedInterfaces?.[0];
					const tags = [...new Set((c.skills ?? []).flatMap((s: any) => s.tags ?? []))].join(", ");
					out(`${c.name} (v${c.version}) — ${c.description}\n  interface: ${iface?.url ?? "?"} [${iface?.protocolBinding ?? "?"} v${iface?.protocolVersion ?? "?"}]${tags ? `\n  tags: ${tags}` : ""}`);
				}
				return;
			}
			if (sub === "send") {
				const promptText = rest.slice(3).join(" ").trim();
				if (!promptText) throw new Error("usage: pine share a2a send <share-id> <prompt...> [--agent <id>] [--async] [--json]");
				const agent = typeof flags.agent === "string" && flags.agent.trim() ? flags.agent.trim() : undefined;
				const body = {
					...(agent ? { agent } : {}),
					message: {
						messageId: `cli-${Date.now()}`,
						role: "ROLE_USER",
						parts: [{ text: promptText }],
					},
					...(flags.async ? { configuration: { returnImmediately: true } } : {}),
				};
				const r = (await api.post(`/shares/remote/${encodeURIComponent(shareId)}/a2a/send`, body)) as any;
				if (flags.json) return out(r);
				const task = r.task;
				const text = task?.artifacts?.[0]?.parts?.find((p: any) => typeof p.text === "string")?.text;
				out(`task ${task?.id ?? "?"} [${task?.status?.state ?? "?"}]${text ? `\n${text}` : ""}`);
				return;
			}
			if (sub === "get") {
				const taskId = rest[3];
				if (!taskId) throw new Error("usage: pine share a2a get <share-id> <task-id> [--json]");
				const task = (await api.post(`/shares/remote/${encodeURIComponent(shareId)}/a2a/get`, { id: taskId })) as any;
				if (flags.json) return out(task);
				const text = task?.artifacts?.[0]?.parts?.find((p: any) => typeof p.text === "string")?.text;
				out(`task ${task?.id ?? "?"} [${task?.status?.state ?? "?"}]${text ? `\n${text}` : ""}`);
				return;
			}
			if (sub === "cancel") {
				const taskId = rest[3];
				if (!taskId) throw new Error("usage: pine share a2a cancel <share-id> <task-id> [--json]");
				const task = (await api.post(`/shares/remote/${encodeURIComponent(shareId)}/a2a/cancel`, { id: taskId })) as any;
				if (flags.json) return out(task);
				out(`task ${task?.id ?? "?"} [${task?.status?.state ?? "?"}]`);
				return;
			}
			throw new Error("usage: pine share a2a <card|send|get|cancel> <share-id> ...");
		}
		case "reset":
			if (!rest[0]) throw new Error("usage: pine reset <agent> [session]");
			return out(await api.post(`/agents/${rest[0]}/reset`, { session: rest[1] }));
		default:
			throw new Error(`unknown command "${cmd}". Run "pine help".`);
	}
}

main().catch((e) => {
	report(e instanceof ConfigError ? e.message : `pine: ${e instanceof Error ? e.message : e}`);
	process.exit(1);
});

/**
 * How far `pine acp add` is, on one line of stderr that is written over in a terminal, and a line per
 * step otherwise. Called without a value, it ends the line.
 */
function progressLine(): (p?: { step: string; done?: number; total?: number }) => void {
	const tty = process.stderr.isTTY;
	let last = "";
	let open = false;
	const mb = (n: number) => `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
	const words: Record<string, string> = { unpack: "Unpacking", npm: "Installing the npm package", copy: "Copying", ask: "Starting it and asking for its models" };
	return (p) => {
		if (!p) {
			if (open) process.stderr.write("\n");
			open = false;
			return;
		}
		const line = p.step === "download" ? `Downloading ${p.done !== undefined ? mb(p.done) : ""}${p.total ? ` of ${mb(p.total)} (${Math.floor(((p.done ?? 0) / p.total) * 100)}%)` : ""}` : `${words[p.step] ?? p.step}…`;
		if (line === last) return;
		if (tty) {
			process.stderr.write(`\r\x1b[2K${line}`);
			open = true;
		} else if (p.step !== "download" || !last.startsWith("Downloading")) process.stderr.write(`${p.step === "download" ? "Downloading…" : line}\n`);
		last = line;
	};
}

/** `pine acp`: the owner's hand on ACP programs (src/acp-install.ts). A running daemon is told, and asks the program itself. */
async function acpCommand(cfg: PineConfig, rest: string[], flags: Record<string, string | boolean>, out: (s: string) => void): Promise<void> {
	const { AcpHost, limitLine, modelsOf, readAcp } = await import("./acp.ts");
	const { available, install, login, remove } = await import("./acp-install.ts");
	const { createLogger } = await import("./util.ts");
	// Everything after "--" overrides the arguments of a --local binary.
	const dashes = rest.indexOf("--");
	const extraArgs = dashes >= 0 ? rest.slice(dashes + 1) : undefined;
	const pos = dashes >= 0 ? rest.slice(0, dashes) : rest;
	const sub = pos[0] ?? "list";
	const id = pos[1];
	const need = () => {
		if (!id) throw new Error(`usage: pine acp ${sub} <id>   (pine acp available lists them)`);
		return id;
	};
	const daemon = async (route: string, body: unknown): Promise<any> => {
		try {
			const api = client(cfg);
			if (!(await reachable(`${api.base}/health`))) return undefined;
			return api.post(route, body);
		} catch {
			return undefined;
		}
	};
	/** Ask the program what it is: through the daemon where one runs, else here. */
	const probe = async (which: string) => {
		const told = await daemon("/acp/refresh", { id: which });
		if (told) return told;
		const host = new AcpHost(cfg, createLogger("warn"), () => undefined);
		try {
			return await host.probe(which);
		} finally {
			await host.stop();
		}
	};
	const say = (which: string, r: { models?: string[]; signIn?: string; chosen?: string }) => {
		if (r.signIn) out(`It answers, but does not work yet (${r.signIn}). Sign in: pine acp login ${which}`);
		else {
			out(`Its models: ${["default", ...(r.models ?? []).filter((m) => m !== "default")].map((m) => `acp-${which}/${m}`).join(", ")}. Choose one for an agent: pine agent update <agent> --model acp-${which}/default`);
			if (r.chosen) out(`Your agents run on ${r.chosen} now: the model before could not answer.`);
		}
	};
	const sayInstalled = (r: { name: string; version?: string; sha256?: string; local?: { from: string; signature?: string } }) => {
		out(`Installed ${r.name}${r.version ? ` ${r.version}` : ""}.`);
		if (r.local) {
			out(`    from: ${r.local.from}`);
			if (r.sha256) out(`    sha256: ${r.sha256}`);
			if (r.local.signature) out(`    signature: ${r.local.signature}`);
		}
	};
	if (sub === "available") {
		for (const a of await available(cfg.home, flags.any === true)) out(`${a.id}  ${a.name} ${a.version}${a.vendor ? ` (${a.vendor})` : ""}${a.installed ? `  [installed: ${a.installed}]` : ""}${a.cannot ? `  [cannot: ${a.cannot}]` : ""}${a.description ? `\n    ${a.description}` : ""}`);
		out("\nThis runs the vendor's own program on your computer, signed in with your account. Your plan's terms decide whether this use is allowed. pine keeps the program in a sandbox and refuses it its own tools: it acts only through pine's.");
		return;
	}
	if (sub === "add") {
		const which = need();
		if (flags.local === true) throw new Error("--local takes a path to the program binary");
		if (flags.local !== undefined && flags.scripts === true) throw new Error("--scripts is for npm packages from the registry, not --local");
		if (extraArgs !== undefined && flags.local === undefined) throw new Error("extra arguments after -- are only used with --local");
		const local = typeof flags.local === "string" ? path.resolve(expandHome(flags.local)) : undefined;
		const shown = progressLine();
		// While a daemon installs it, what it is at is asked of the daemon.
		const progress = new AbortController();
		let polling = false;
		const watch = setInterval(async () => {
			if (polling) return;
			polling = true;
			try {
				const info = await client(cfg).get("/acp", progress.signal);
				if (!progress.signal.aborted && info.progress?.[which]) shown(info.progress[which]);
			} catch {
				// Progress is optional; the install reports its own errors.
			} finally {
				polling = false;
			}
		}, 500);
		let told: any;
		try {
			told = await daemon("/acp/add", { id: which, any: flags.any === true, scripts: flags.scripts === true, ...(local !== undefined ? { local } : {}), ...(extraArgs !== undefined ? { args: extraArgs } : {}) });
		} finally {
			clearInterval(watch);
			progress.abort();
			shown();
		}
		if (told) {
			sayInstalled(told);
			return say(which, told);
		}
		const e = await install(cfg, which, { any: flags.any === true, scripts: flags.scripts === true, local, args: extraArgs, progress: shown }).finally(() => shown());
		sayInstalled(e);
		return say(which, await probe(which));
	}
	if (sub === "login") {
		const which = need();
		await login(cfg, which, out, typeof flags.method === "string" ? flags.method : undefined);
		return say(which, await probe(which));
	}
	if (sub === "models") return say(need(), await probe(need()));
	if (sub === "remove") {
		const which = need();
		if (!(await daemon("/acp/remove", { id: which }))) remove(cfg, which);
		return out(`Removed ${which}, with its sign-in.`);
	}
	if (sub === "list") {
		const all = Object.entries(readAcp(cfg.home).harnesses);
		if (!all.length) return out("no ACP programs. pine acp available lists what can be installed; see docs/references/acp.md");
		// The usage limits are the daemon's: what each program reported while it ran there.
		const told: any = await (async () => {
			try {
				const api = client(cfg);
				if (!(await reachable(`${api.base}/health`))) return undefined;
				return await api.get("/acp");
			} catch {
				return undefined;
			}
		})();
		for (const [which, e] of all) {
			out(`${which}  ${e.name}${e.version ? ` ${e.version}` : ""}${e.local ? "  [local]" : ""}`);
			out(`    models: ${modelsOf(e).map((m) => `acp-${which}/${m.id}`).join(", ")}`);
			if (e.local) out(`    local: ${e.local.from} (${[e.sha256 ? `sha256 ${e.sha256.slice(0, 12)}` : undefined, e.local.signature].filter(Boolean).join(", ")})`);
			const limit = told?.installed?.find((p: any) => p.id === which)?.limit;
			if (limit) out(`    ${limitLine(limit)}`);
		}
		return;
	}
	throw new Error("usage: pine acp available|add|login|list|models|remove");
}
